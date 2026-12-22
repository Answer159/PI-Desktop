!ifndef BUILD_UNINSTALLER
  !include "shortcut-cleanup.nsh"
!endif

!define PI_TOAST_KEY "Software\Classes\AppUserModelId\${APP_ID}"

; SHCTX follows the selected installation scope. Bind the toast header to
; the same identity as the Start Menu shortcut and running windows.
!macro customInstall
  ; Electron writes current-user notification links even on machine installs.
  SetShellVarContext current
  !insertmacro PiCleanStartMenu "$SMPROGRAMS"
  ${If} $installMode == "all"
    SetShellVarContext all
    !insertmacro PiCleanStartMenu "$SMPROGRAMS"
  ${EndIf}
  WriteRegStr SHCTX "${PI_TOAST_KEY}" "DisplayName" "${PRODUCT_NAME}"
  WriteRegStr SHCTX "${PI_TOAST_KEY}" "IconUri" "$INSTDIR\resources\tray-icon.png"
!macroend

!macro customUnInstall
  DeleteRegValue SHCTX "${PI_TOAST_KEY}" "DisplayName"
  DeleteRegValue SHCTX "${PI_TOAST_KEY}" "IconUri"
  DeleteRegKey /ifempty SHCTX "${PI_TOAST_KEY}"
!macroend

!ifndef BUILD_UNINSTALLER
  !macro customInstallMode
    ; Let the assisted installer apply the selected scope and handle elevation.
    ${If} ${isUpdated}
    ${AndIf} $hasPerMachineInstallation != $hasPerUserInstallation
    ${AndIfNot} ${isForAllUsers}
    ${AndIfNot} ${isForCurrentUser}
      StrCpy $isForceMachineInstall $hasPerMachineInstallation
      StrCpy $isForceCurrentInstall $hasPerUserInstallation
    ${EndIf}
  !macroend
!endif
