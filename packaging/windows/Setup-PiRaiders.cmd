@echo off
setlocal EnableExtensions DisableDelayedExpansion
set "PIRAIDERS_BUNDLE_ROOT=%~dp0"
set "PIRAIDERS_BUNDLE_EXIT=0"
rem Q-039: started by a double-click, the entry waits for a key at its end.
set "PIRAIDERS_ENTRY_NAME=%~nx0"
set "PIRAIDERS_OWN_WINDOW="
if not defined PIRAIDERS_NO_PAUSE if not defined CI call :piraiders_own_window
rem Q-059: --autostart on or --autostart off sets start at sign-in without asking.
rem #376: --firewall on or --firewall off sets the Windows Firewall rules without asking.
set "PIRAIDERS_SETUP_ARGS="
set "PIRAIDERS_SETUP_KNOWN="
if "%~1"=="" if "%~2"=="" set "PIRAIDERS_SETUP_KNOWN=1"
if "%~1"=="--pin-offline" if "%~2"=="" set "PIRAIDERS_SETUP_ARGS=--pin-offline"
if "%~1"=="--autostart" if "%~2"=="on" if "%~3"=="" set "PIRAIDERS_SETUP_ARGS=--autostart on"
if "%~1"=="--autostart" if "%~2"=="off" if "%~3"=="" set "PIRAIDERS_SETUP_ARGS=--autostart off"
if "%~1"=="--firewall" if "%~2"=="on" if "%~3"=="" set "PIRAIDERS_SETUP_ARGS=--firewall on"
if "%~1"=="--firewall" if "%~2"=="off" if "%~3"=="" set "PIRAIDERS_SETUP_ARGS=--firewall off"
if defined PIRAIDERS_SETUP_ARGS set "PIRAIDERS_SETUP_KNOWN=1"
if not defined PIRAIDERS_SETUP_KNOWN (
  echo Only one of the optional --pin-offline, --autostart on or off, or --firewall on or off is supported. Read README-WINDOWS.md.
  set "PIRAIDERS_BUNDLE_EXIT=2"
  goto piraiders_end
)
if not exist "%PIRAIDERS_BUNDLE_ROOT%runtime\node.exe" (
  echo Bundled Node runtime is missing. Extract a complete bundle.
  set "PIRAIDERS_BUNDLE_EXIT=2"
  goto piraiders_end
)
rem Q-077: without arguments Setup writes a missing machine file itself, after a Y.
if defined PIRAIDERS_SETUP_ARGS if not exist "%PIRAIDERS_BUNDLE_ROOT%app\config\piraiders-app.json" (
  echo Application configuration is missing. Read README-WINDOWS.md before starting.
  set "PIRAIDERS_BUNDLE_EXIT=2"
  goto piraiders_end
)
pushd "%PIRAIDERS_BUNDLE_ROOT%app" || (
  set "PIRAIDERS_BUNDLE_EXIT=2"
  goto piraiders_end
)
"%PIRAIDERS_BUNDLE_ROOT%runtime\node.exe" "%PIRAIDERS_BUNDLE_ROOT%app\scripts\piraiders-setup.cjs" --machine "%PIRAIDERS_BUNDLE_ROOT%app\config\piraiders-app.json" %PIRAIDERS_SETUP_ARGS%
set "PIRAIDERS_BUNDLE_EXIT=%ERRORLEVEL%"
popd
:piraiders_end
if defined PIRAIDERS_OWN_WINDOW (
  echo.
  echo Press any key to close this window.
  pause >nul
)
exit /b %PIRAIDERS_BUNDLE_EXIT%

rem Explorer starts a double-clicked entry in its own window as
rem cmd.exe /c ""ENTRY" " (the path of ENTRY, then quote, space, quote).
rem A console, PowerShell, Node, CI or another script never starts it so.
:piraiders_own_window
setlocal EnableDelayedExpansion
set "PIRAIDERS_LINE=!CMDCMDLINE!"
set PIRAIDERS_TAIL=" "
set "PIRAIDERS_SEEN="
if /i not "!PIRAIDERS_LINE:%PIRAIDERS_ENTRY_NAME%=!"=="!PIRAIDERS_LINE!" if "!PIRAIDERS_LINE:~-3!"=="!PIRAIDERS_TAIL!" set "PIRAIDERS_SEEN=1"
endlocal & set "PIRAIDERS_OWN_WINDOW=%PIRAIDERS_SEEN%"
exit /b 0
