@echo off
REM Worker do Claude: olha a fila do gestor e executa as tarefas no OneFlow.
REM Para iniciar com o Windows: atalho deste arquivo em shell:startup
cd /d "%~dp0"
title Worker do Claude - Gestor
node worker.mjs rodar
pause
