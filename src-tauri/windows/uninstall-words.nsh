; The uninstaller's box (hooks.nsh ANOTHERIM_UNCONFIRM_SHOW) in the app's
; five languages, by the user's Windows display language as
; src-tauri/src/startup_text.rs `lang` has it. UTF-8, included as such.
!macro ANOTHERIM_UNINSTALL_WORDS out
  System::Call 'kernel32::GetUserDefaultUILanguage() i .r9'
  IntOp $9 $9 & 0x3ff
  ${Select} $9
    ${Case} 25 ; 0x19
      StrCpy ${out} "Удалить также сообщения и ключи"
    ${Case} 34 ; 0x22
      StrCpy ${out} "Видалити також повідомлення та ключі"
    ${Case} 37 ; 0x25
      StrCpy ${out} "Kustuta ka sõnumid ja võtmed"
    ${Case} 10 ; 0x0a
      StrCpy ${out} "Borrar también los mensajes y las claves"
    ${CaseElse}
      StrCpy ${out} "Delete messages and keys too"
  ${EndSelect}
!macroend
