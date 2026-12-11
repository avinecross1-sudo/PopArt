; Extra steps for the PopArt installer (electron-builder includes this file).
; After installing, offer to install the Photoshop panel that ships with the app, through Adobe's
; Unified Plugin Installer Agent (part of Creative Cloud). Skipped in silent installs and when
; Creative Cloud isn't there. The panel can also be installed later from Help > Install Photoshop panel.

!macro customInstall
  IfSilent popart_ps_done
  StrCpy $R8 "$INSTDIR\resources\photoshop\popart-photoshop.ccx"
  IfFileExists "$R8" 0 popart_ps_done
  StrCpy $R9 "$COMMONFILES64\Adobe\Adobe Desktop Common\RemoteComponents\UPI\UnifiedPluginInstallerAgent\UnifiedPluginInstallerAgent.exe"
  IfFileExists "$R9" popart_ps_ask 0
  StrCpy $R9 "$COMMONFILES32\Adobe\Adobe Desktop Common\RemoteComponents\UPI\UnifiedPluginInstallerAgent\UnifiedPluginInstallerAgent.exe"
  IfFileExists "$R9" popart_ps_ask popart_ps_done
  popart_ps_ask:
    MessageBox MB_YESNO|MB_ICONQUESTION "Also install the PopArt 2.5D panel for Photoshop?$\r$\n$\r$\nIt needs Photoshop 2022 or later. Creative Cloud installs it; afterwards open Plugins > PopArt 2.5D in Photoshop." IDNO popart_ps_done
    DetailPrint "Installing the Photoshop panel..."
    ClearErrors
    ExecWait '"$R9" /install "$R8"' $R7
    IfErrors popart_ps_fallback
    StrCmp $R7 "0" popart_ps_done popart_ps_fallback
  popart_ps_fallback:
    ; Let Creative Cloud handle the .ccx the same way as a double-click.
    ExecShell "open" "$R8"
  popart_ps_done:
!macroend
