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
;   starts this exe, with Task Manager's word on it.

!define ANOTHERIM_PROGID "Software\Classes\im.another.messenger.xmpp"
!define ANOTHERIM_CAPS "Software\im.another.messenger\Capabilities"
!define ANOTHERIM_REGAPPS "Software\RegisteredApplications"
!define ANOTHERIM_RUN "Software\Microsoft\Windows\CurrentVersion\Run"
!define ANOTHERIM_APPROVED "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"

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
  ${If} $UpdateMode <> 1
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
