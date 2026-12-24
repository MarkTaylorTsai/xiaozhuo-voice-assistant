!macro customUnInstall
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "XiaoZhuoDesktop"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "XiaoZhuoDesktop"
  ; 安裝程式自己留的一份安裝檔
  Delete "$LOCALAPPDATA\xiaozhuo-desktop-updater\installer.exe"
  RMDir "$LOCALAPPDATA\xiaozhuo-desktop-updater"
  DeleteRegKey HKCU "Software\Classes\xiaozhuoapp"
!macroend
