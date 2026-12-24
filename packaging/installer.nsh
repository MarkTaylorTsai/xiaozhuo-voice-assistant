!macro customUnInstall
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "XiaoZhuoAssistant"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "XiaoZhuoAssistant"
  ; 安裝程式自己留的一份安裝檔
  Delete "$LOCALAPPDATA\xiaozhuo-assistant-updater\installer.exe"
  RMDir "$LOCALAPPDATA\xiaozhuo-assistant-updater"
!macroend
