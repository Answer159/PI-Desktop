import { useState } from "react";
import { useTranslation } from "react-i18next";
import { isMixaiProvider, type MixaiModelLimits, type ModelBinding, type ProviderPublic } from "@pi-desktop/shared";
import { SettingsCard, SettingsRow } from "../../features/settings/primitives";
import { Button } from "../ui";
import { ModelTokenLimits } from "./ModelAdvancedSettings";
import { SettingsMenuSelect } from "./SettingsMenuSelect";

type Props = {
  providers: ProviderPublic[];
  defaultProviderId?: string;
  defaultModelId?: string;
  onSave: (limits: MixaiModelLimits) => Promise<void>;
};

export function MixaiModelLimitsCard({ providers, defaultProviderId, defaultModelId, onSave }: Props) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const options = providers.flatMap(provider =>
    provider.managedBy === "iagent" && isMixaiProvider(provider.id)
      ? provider.models.map(binding => ({
          id: JSON.stringify([provider.id, binding.id]),
          label: provider.name + " · " + binding.id,
          providerId: provider.id,
          binding,
        }))
      : [],
  );
  const current = options.find(option => option.id === selected) ??
    options.find(option => option.providerId === defaultProviderId && option.binding.id === defaultModelId) ??
    options[0];
  if (!current) return null;

  return (
    <SettingsCard title={t("settings.mixaiModelLimits")}>
      <SettingsRow title={t("settings.models")}>
        <SettingsMenuSelect
          label={t("settings.mixaiModelLimits")}
          className="settings-model-select"
          options={options}
          value={current.id}
          onChange={setSelected}
          busy={busy}
        />
      </SettingsRow>
      <LimitEditor
        key={current.id}
        providerId={current.providerId}
        binding={current.binding}
        onSave={onSave}
        busy={busy}
        setBusy={setBusy}
      />
    </SettingsCard>
  );
}

function LimitEditor({ providerId, binding, onSave, busy, setBusy }: {
  providerId: string;
  binding: ModelBinding;
  onSave: Props["onSave"];
  busy: boolean;
  setBusy: (busy: boolean) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<Partial<ModelBinding>>({});
  const [failed, setFailed] = useState(false);
  const model = { ...binding, ...draft };
  const valid = [model.contextWindow, model.maxTokens].every(n => Number.isSafeInteger(n) && n > 0);
  const pinned = binding.contextWindowSource === "user" || binding.maxTokensSource === "user";

  async function save(reset: boolean) {
    setBusy(true);
    setFailed(false);
    try {
      await onSave({
        providerId, modelId: binding.id,
        contextWindow: !reset && model.contextWindowSource === "user" ? model.contextWindow : undefined,
        maxTokens: !reset && model.maxTokensSource === "user" ? model.maxTokens : undefined,
      });
      setDraft({});
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset className="mixai-model-limits" disabled={busy} aria-label={t("settings.mixaiModelLimits")}>
      <ModelTokenLimits
        binding={model}
        followsCatalog={model.contextWindowSource === "catalog"}
        updateBinding={(_, patch) => setDraft(previous => ({ ...previous, ...patch }))}
      />
      <div className="model-config-section-head">
        <Button type="button" size="sm" variant="ghost" disabled={!pinned} onClick={() => void save(true)}>
          {t("settings.restoreModelLimits")}
        </Button>
        {failed ? <span role="alert">{t("settings.modelLimitsSaveFailed")}</span> : null}
        <Button type="button" size="sm" variant="primary"
          disabled={!valid || !Object.keys(draft).length} onClick={() => void save(false)}>
          {t("settings.save")}
        </Button>
      </div>
    </fieldset>
  );
}
