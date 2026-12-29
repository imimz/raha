; Uninstalling ends Raha at once. If it was in "incognito" just then, the clock would stay in the server's country,
; with nobody left to put it back; see src/lib/disguise.js, which writes this file and removes it after putting things back.
!macro customUnInstall
  StrCpy $R9 "$APPDATA\${PRODUCT_FILENAME}\disguise.ini"
  ${If} ${FileExists} "$R9"
    ReadINIStr $R1 "$R9" "before" "zone"
    ReadINIStr $R2 "$R9" "ours" "zone"
    nsExec::ExecToStack '"$SYSDIR\tzutil.exe" /g'
    Pop $R3
    Pop $R4
    ${If} $R1 != ""
    ${AndIf} $R4 == $R2
      nsExec::Exec '"$SYSDIR\tzutil.exe" /s "$R1"'
      Pop $R3
    ${EndIf}
    ReadINIStr $R1 "$R9" "before" "nation"
    ReadINIStr $R2 "$R9" "ours" "nation"
    ReadRegStr $R4 HKCU "Control Panel\International\Geo" "Nation"
    ${If} $R1 != ""
    ${AndIf} $R4 == $R2
      System::Call 'kernel32::SetUserGeoID(i $R1)'
    ${EndIf}
    Delete "$R9"
  ${EndIf}
!macroend
