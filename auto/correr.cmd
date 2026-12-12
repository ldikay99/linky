@echo off
rem Lanzador para el Programador de tareas: correr.cmd manana|tarde|revisar
cd /d C:\Users\RafaelAntonioEscalan\linky
set "LOG=%USERPROFILE%\.linky\auto\programador.log"
echo [%date% %time%] %1 >> "%LOG%"
if "%1"=="manana" node node_modules\tsx\dist\cli.mjs auto\manana.ts --apply >> "%LOG%" 2>&1
if "%1"=="tarde" node node_modules\tsx\dist\cli.mjs auto\tarde.ts >> "%LOG%" 2>&1
if "%1"=="revisar" node node_modules\tsx\dist\cli.mjs auto\revisar.ts >> "%LOG%" 2>&1
