; Tauri's NSIS installer hooks (bundle > windows > nsis > installerHooks,
; given by docker/tauri-windows.sh). The template itself writes the xmpp:
; scheme under Software\Classes\xmpp (plugins > deep-link > desktop >
; schemes, from the same script) and removes it at uninstall; these add
; what it does not (src-tauri/src/url_scheme.rs and autostart_run.rs say
; what each value is):
;
; - after the install, the app's entry in Windows' Default apps: the ProgID
;   im.another.messenger.xmpp, Software\im.another.messenger\Capabilities
;   and its name in Software\RegisteredApplications, which the app also
;   keeps up to date at every start; and a portable copy's registration of
;   the toasts' AppUserModelId removed, since the Start Menu shortcut made
;   here registers the ID from now on (src-tauri/src/aumid.rs);
; - after an uninstall (not an update's), those again when they still name
;   this exe, and every autostart value (Software\Microsoft\Windows\
;   CurrentVersion\Run, the default profile's and each --profile's) that
;   starts this exe, with Task Manager's word on it. Not when a newer
;   setup.exe run by hand uninstalls this copy before installing (its
;   reinstall page's default): the template runs the uninstaller in place,
;   `"$INSTDIR\uninstall.exe" _?=$INSTDIR`, without /UPDATE, whereas an
;   uninstall the person started (Settings' Apps, the Start Menu) runs a
;   copy of the uninstaller from the temporary folder, so it is told by
;   $EXEDIR being the install folder. The files come back at the same path,
;   the values stay valid, and the finish page still finds the Default
;   apps entry and keeps the person's "Start with Windows" (the shell audit
;   of 2026-11-03, D-2);
; - on the finish page, "Start with Windows" below the template's own
;   "Launch another.im now" (its Run box) and desktop shortcut box: the
;   default profile's Run value, the one Settings' "Start with the system"
;   writes (autostart_run.rs: named after the identifier, the exe quoted,
;   --background), with Task Manager's word on it removed when ticked, and
;   both removed when unticked, and then the AutostartOff mark left under
;   Software\im.another.messenger, which the app takes as the setting turned
;   off (autostart_run.rs OFF_MARK; the app starts at login by default on
;   Windows, the user, 2026-11-16). Ticked on a first install (no Default
;   apps entry yet, which both this installer and the app write); on an
;   update, ticked unless the value does not start this exe and the setting
;   was turned off -- in the app (background.json's "autostart": false) or
;   on this page before -- so a setting turned off stays off. A silent or
;   passive install has no finish page and leaves the setting as it was. docker/tauri-windows.sh adds the
;   page's two hooks to tauri's template (ANOTHERIM_FINISH_PAGE before its
;   MUI_PAGE_FINISH, ANOTHERIM_FINISH_FUNCTIONS after it, where MUI's
;   finish page variables exist).

!define ANOTHERIM_PROGID "Software\Classes\im.another.messenger.xmpp"
!define ANOTHERIM_CAPS "Software\im.another.messenger\Capabilities"
!define ANOTHERIM_REGAPPS "Software\RegisteredApplications"
!define ANOTHERIM_RUN "Software\Microsoft\Windows\CurrentVersion\Run"
!define ANOTHERIM_APPROVED "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"
!define ANOTHERIM_KEY "Software\im.another.messenger"

; Whether this user had the app before this install (the Default apps
; entry), read before NSIS_HOOK_POSTINSTALL writes it; the finish page's
; "Start with Windows" box and its state.
Var AnotherimSeen
Var AnotherimAutostart
Var AnotherimAutostartState

!macro NSIS_HOOK_PREINSTALL
  ReadRegStr $AnotherimSeen HKCU "${ANOTHERIM_CAPS}" "ApplicationName"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "${ANOTHERIM_PROGID}" "" "XMPP link"
  WriteRegStr HKCU "${ANOTHERIM_PROGID}\DefaultIcon" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr HKCU "${ANOTHERIM_PROGID}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  WriteRegStr HKCU "${ANOTHERIM_CAPS}" "ApplicationName" "another.im"
  WriteRegStr HKCU "${ANOTHERIM_CAPS}" "ApplicationDescription" "Messages and calls over XMPP"
  WriteRegStr HKCU "${ANOTHERIM_CAPS}\URLAssociations" "xmpp" "im.another.messenger.xmpp"
  WriteRegStr HKCU "${ANOTHERIM_REGAPPS}" "another.im" "${ANOTHERIM_CAPS}"
  DeleteRegKey HKCU "Software\Classes\AppUserModelId\${BUNDLEID}"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; In place ($EXEDIR is $INSTDIR): an installer's uninstall before it
  ; installs again, which keeps them as an update does.
  ${If} $UpdateMode <> 1
  ${AndIf} $EXEDIR != $INSTDIR
    ReadRegStr $R7 HKCU "${ANOTHERIM_PROGID}\shell\open\command" ""
    ${If} $R7 == "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
      DeleteRegKey HKCU "${ANOTHERIM_PROGID}"
      DeleteRegKey HKCU "Software\im.another.messenger"
      DeleteRegValue HKCU "${ANOTHERIM_REGAPPS}" "another.im"
    ${EndIf}
    ; Every Run value whose command starts with this exe, quoted.
    StrLen $R6 "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
    StrCpy $R9 0
    ${Do}
      ClearErrors
      EnumRegValue $R8 HKCU "${ANOTHERIM_RUN}" $R9
      ${If} ${Errors}
      ${OrIf} $R8 == ""
        ${Break}
      ${EndIf}
      ReadRegStr $R7 HKCU "${ANOTHERIM_RUN}" $R8
      StrCpy $R5 $R7 $R6
      ${If} $R5 == "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
        DeleteRegValue HKCU "${ANOTHERIM_RUN}" $R8
        DeleteRegValue HKCU "${ANOTHERIM_APPROVED}" $R8
      ${Else}
        IntOp $R9 $R9 + 1
      ${EndIf}
    ${Loop}
  ${EndIf}
!macroend

; The finish page's words and hooks, inserted by docker/tauri-windows.sh
; just before the template's `!insertmacro MUI_PAGE_FINISH`. The template
; is English only, and so are these.
!macro ANOTHERIM_FINISH_PAGE
  !define MUI_FINISHPAGE_RUN_TEXT "Launch ${PRODUCTNAME} now"
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW AnotherimFinishShow
  !define MUI_PAGE_CUSTOMFUNCTION_LEAVE AnotherimFinishLeave
!macroend

; The page's functions, inserted just after `!insertmacro MUI_PAGE_FINISH`.
!macro ANOTHERIM_FINISH_FUNCTIONS
  Function AnotherimFinishShow
    ; Below MUI's two boxes: its text ends at 67u (17u + the 10u title + the
    ; 40u text), the Run box sits at 72u and the desktop shortcut's at 92u.
    ${NSD_CreateCheckbox} 120u 112u 195u 10u "Start with Windows"
    Pop $AnotherimAutostart
    SetCtlColors $AnotherimAutostart "${MUI_TEXTCOLOR}" "${MUI_BGCOLOR}"
    ${If} ${IsHighContrastModeActive}
      System::Call 'UXTHEME::SetWindowTheme(p$AnotherimAutostart,w" ",w" ")'
    ${EndIf}
    StrCpy $AnotherimAutostartState ${BST_CHECKED}
    ${If} $AnotherimSeen != ""
      ; An update: unticked only when the value does not start this exe and
      ; the setting was turned off, on this page before or in the app.
      ReadRegStr $R7 HKCU "${ANOTHERIM_RUN}" "${BUNDLEID}"
      StrLen $R6 "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
      StrCpy $R5 $R7 $R6
      ${If} $R5 != "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
        ReadRegDWORD $R4 HKCU "${ANOTHERIM_KEY}" "AutostartOff"
        ${If} $R4 == 1
          StrCpy $AnotherimAutostartState ${BST_UNCHECKED}
        ${Else}
          ; The app's settings file (background.rs), pretty-printed JSON.
          ReadEnvStr $R3 APPDATA
          ClearErrors
          FileOpen $R2 "$R3\${BUNDLEID}\background.json" r
          ${IfNot} ${Errors}
            ${Do}
              ClearErrors
              FileRead $R2 $R1
              ${If} ${Errors}
                ${Break}
              ${EndIf}
              StrCpy $R0 $R1 20
              ${If} $R0 == '  "autostart": false'
                StrCpy $AnotherimAutostartState ${BST_UNCHECKED}
                ${Break}
              ${EndIf}
            ${Loop}
            FileClose $R2
          ${EndIf}
        ${EndIf}
      ${EndIf}
    ${EndIf}
    SendMessage $AnotherimAutostart ${BM_SETCHECK} $AnotherimAutostartState 0
  FunctionEnd

  Function AnotherimFinishLeave
    SendMessage $AnotherimAutostart ${BM_GETCHECK} 0 0 $AnotherimAutostartState
    ${If} $AnotherimAutostartState = ${BST_CHECKED}
      WriteRegStr HKCU "${ANOTHERIM_RUN}" "${BUNDLEID}" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" --background"
      DeleteRegValue HKCU "${ANOTHERIM_APPROVED}" "${BUNDLEID}"
      DeleteRegValue HKCU "${ANOTHERIM_KEY}" "AutostartOff"
    ${Else}
      ; Turned off here: the app does not turn it on by default.
      WriteRegDWORD HKCU "${ANOTHERIM_KEY}" "AutostartOff" 1
      ReadRegStr $R7 HKCU "${ANOTHERIM_RUN}" "${BUNDLEID}"
      StrLen $R6 "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
      StrCpy $R5 $R7 $R6
      ${If} $R5 == "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
        DeleteRegValue HKCU "${ANOTHERIM_RUN}" "${BUNDLEID}"
        DeleteRegValue HKCU "${ANOTHERIM_APPROVED}" "${BUNDLEID}"
      ${EndIf}
    ${EndIf}
  FunctionEnd
!macroend
