; Called after electron-builder creates the replacement Start menu entry.
; Never resolve a missing link (which can search other drives or show UI).
!include LogicLib.nsh
!include Win\COM.nsh
!include Win\Propkey.nsh

!macro PiCleanStartMenu directory
  Push "${directory}\Electron.lnk"
  Call PiRemoveStaleShortcut
  Push "${directory}\PI-Desktop.lnk"
  Call PiRemoveStaleShortcut
!macroend

Function PiRemoveStaleShortcut
  Exch $9
  System::Store S
  IfFileExists "$9" 0 done
  !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ".r8"
  ${If} $8 != 0
    Goto done
  ${EndIf}
  ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}",.r1).r8'
  ${If} $8 != 0
    Goto releaseLink
  ${EndIf}
  ${IPersistFile::Load} $1 '(r9,0).r8'
  ${IUnknown::Release} $1 ""
  ${If} $8 != 0
    Goto releaseLink
  ${EndIf}
  ; SLGP_RAWPATH. Only consider a complete local PI executable path.
  ${IShellLink::GetPath} $0 '(.r2,${NSIS_MAX_STRLEN},0,4).r8'
  ${If} $8 != 0
    Goto releaseLink
  ${EndIf}
  StrCpy $3 $2 2 1
  StrCmp $3 ":\" 0 releaseLink
  StrCpy $3 $2 3
  System::Call 'kernel32::GetDriveTypeW(w r3)i.r4'
  StrCmp $4 3 0 releaseLink
  StrCpy $3 $2 15 -15
  StrCmp $3 "\PI-Desktop.exe" 0 releaseLink

  ; A generic Electron.lnk can belong to any application. Require the
  ; exact Windows identity embedded in the shortcut as a second check.
  ${IUnknown::QueryInterface} $0 '("${IID_IPropertyStore}",.r1).r8'
  ${If} $8 != 0
    Goto releaseLink
  ${EndIf}
  System::Call '*${SYSSTRUCT_PROPERTYKEY}(${PKEY_AppUserModel_ID})p.r3'
  System::Call '*${SYSSTRUCT_PROPVARIANT}(0,0,0)p.r4'
  ${IPropertyStore::GetValue} $1 '($3,$4).r8'
  StrCpy $5 ""
  ${If} $8 == 0
    System::Call 'propsys::PropVariantToString(p r4,w .r5,i ${NSIS_MAX_STRLEN})i.r8'
  ${EndIf}
  System::Call 'ole32::PropVariantClear(p r4)'
  System::Free $4
  System::Free $3
  ${IUnknown::Release} $1 ""
  StrCmp $8 0 0 releaseLink
  StrCmpS $5 "${APP_ID}" 0 releaseLink

  ; Only ERROR_FILE_NOT_FOUND and ERROR_PATH_NOT_FOUND prove staleness.
  ; Preserve links on access errors, unmounted drives and other failures.
  System::Call 'kernel32::GetFileAttributesW(w r2)i.r3 ?e'
  Pop $4
  StrCmp $3 -1 0 releaseLink
  ${If} $4 == 2
  ${OrIf} $4 == 3
    ClearErrors
    Delete "$9"
    ${If} ${Errors}
      DetailPrint "Unable to remove obsolete PI-Desktop shortcut: $9"
    ${Else}
      System::Call 'shell32::SHChangeNotify(i 4,i 0x0005,w r9,p 0)'
    ${EndIf}
  ${EndIf}
releaseLink:
  ${IUnknown::Release} $0 ""
done:
  ClearErrors
  System::Store L
  Pop $9
FunctionEnd
