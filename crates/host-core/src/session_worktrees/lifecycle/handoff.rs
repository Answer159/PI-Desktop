//! Transfer one idle conversation without replacing its session or transcript.
use super::*;

pub async fn handoff(
    state: &SharedState,
    git: &GitRunner,
    session_id: &str,
    project_path: &str,
    // A return to the local project always requires explicit merge approval.
    local_preview: Option<&str>,
) -> Result<(), WorktreeError> {
    let project = Path::new(project_path);
    let repo = probe(git, project).await?;
    let _guard = repo_lock::lock(&repo.common_dir).await;
    let _hold = hold_session(state, session_id).await?;
    let rows = {
        let st = state.lock().await;
        let current = sessions::session_summary(&st.db, session_id)?.and_then(|s| s.project_path);
        if current.as_deref() != Some(project_path) {
            return Err(WorktreeError::new(
                "WORKTREE_MOVE_UNSUPPORTED",
                "project changed",
            ));
        }
        registry::for_session(&st.db, session_id)?
    };
    if rows.iter().any(|row| {
        row.delegation_id.is_some()
            || row.setup_status == Some(SetupStatus::Running)
            || row.status == WorktreeStatus::Creating
    }) {
        return Err(WorktreeError::new(
            "WORKTREE_BUSY",
            "worktree setup or delegation pending",
        ));
    }
    if !merge::worktree_status(git, project).await?.is_empty()
        || merge::merge_in_progress(git, project).await?
    {
        return Err(WorktreeError::new(
            "WORKTREE_HANDOFF_DIRTY",
            "commit local changes first",
        ));
    }
    let Some(token) = local_preview else {
        if !rows.is_empty() || probe(git, project).await? != repo {
            return Err(WorktreeError::new(
                "WORKTREE_MOVE_UNSUPPORTED",
                "workspace changed",
            ));
        }
        create_locked(state, git, session_id, project_path, &repo, false).await?;
        return Ok(());
    };

    let target = merge_target(state, session_id).await?;
    let row = &target.row;
    let root = Path::new(&row.path);
    if !is_real_dir_chain(root, &row.prefix) {
        return Err(missing_error());
    }
    if repo.common_dir != Path::new(&row.common_dir)
        || repo.prefix != row.prefix
        || repo.branch != row.owner_branch
        || probe(git, root).await?.common_dir != repo.common_dir
    {
        return Err(WorktreeError::new(
            "WORKTREE_OWNER_BRANCH_CHANGED",
            "owner changed",
        ));
    }
    merge::ensure_own_branch(git, row).await?;
    ensure_no_ignored(git, root).await?;
    merge_locked(state, git, session_id, token, &target).await?;

    // Never discard extra files, ignored setup output, or an unmerged ref.
    let tip = git.run(root, &["rev-parse", "HEAD"]).await?;
    merge::ensure_own_branch(git, row).await?;
    ensure_no_ignored(git, root).await?;
    if probe(git, project).await? != repo
        || !git
            .output(
                project,
                &["merge-base", "--is-ancestor", tip.trim(), "HEAD"],
            )
            .await?
            .success()
        || !merge::worktree_status(git, root).await?.is_empty()
        || merge::merge_in_progress(git, root).await?
    {
        return Err(WorktreeError::new(
            "WORKTREE_CHANGED_SINCE_PREVIEW",
            "workspace changed",
        ));
    }
    ensure_idle(&state.lock().await.db, session_id)?;
    git.run(project, &["worktree", "unlock", &row.path]).await?;
    if let Err(error) = git.run(project, &["worktree", "remove", &row.path]).await {
        let _ = git.run(project, &["worktree", "lock", &row.path]).await;
        return Err(error.into());
    }
    registry::remove(&state.lock().await.db, &row.id)?;
    // A concurrent commit must keep its branch even after the folder is gone.
    if let Err(error) = git
        .run(
            project,
            &[
                "update-ref",
                "-d",
                &merge::head_ref(&row.branch),
                tip.trim(),
            ],
        )
        .await
    {
        tracing::warn!(%error, "retained the session branch after handoff");
    }
    Ok(())
}

async fn ensure_no_ignored(git: &GitRunner, root: &Path) -> Result<(), WorktreeError> {
    if !git
        .run(
            root,
            &[
                "ls-files",
                "-z",
                "--others",
                "--ignored",
                "--exclude-standard",
                "--directory",
            ],
        )
        .await?
        .is_empty()
    {
        return Err(WorktreeError::new(
            "WORKTREE_HANDOFF_IGNORED",
            "move ignored worktree files first",
        ));
    }
    Ok(())
}
