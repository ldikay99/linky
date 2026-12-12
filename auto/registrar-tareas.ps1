# Registra (o reemplaza) las 3 tareas de Linky en el Programador de tareas de Windows, para el usuario actual.
# Para quitarlas: Unregister-ScheduledTask -TaskName 'Linky*' -Confirm:$false
$cmd = 'C:\Users\RafaelAntonioEscalan\linky\auto\correr.cmd'
$dias = 'Monday','Tuesday','Wednesday','Thursday','Friday'
$set = New-ScheduledTaskSettingsSet -StartWhenAvailable -DontStopIfGoingOnBatteries -AllowStartIfOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 1) -MultipleInstances IgnoreNew
function Registrar($nombre, $arg, $triggers) {
  $acc = New-ScheduledTaskAction -Execute $cmd -Argument $arg
  Register-ScheduledTask -TaskName $nombre -Action $acc -Trigger $triggers -Settings $set -Description "Linky: $arg" -Force | Out-Null
  Write-Output "registrada $nombre"
}
Registrar 'Linky - 1 Manana (En Curso)' 'manana' (New-ScheduledTaskTrigger -Weekly -DaysOfWeek $dias -At 7:00am)
Registrar 'Linky - 2 Tarde (propuesta)' 'tarde' (New-ScheduledTaskTrigger -Weekly -DaysOfWeek $dias -At 5:30pm)
$rev = New-ScheduledTaskTrigger -Weekly -DaysOfWeek $dias -At 5:45pm
$rev.Repetition = (New-ScheduledTaskTrigger -Once -At 5:45pm -RepetitionInterval (New-TimeSpan -Minutes 15) -RepetitionDuration (New-TimeSpan -Hours 3 -Minutes 15)).Repetition
$rev2 = New-ScheduledTaskTrigger -Weekly -DaysOfWeek $dias -At 6:45am
Registrar 'Linky - 3 Revisar respuesta' 'revisar' @($rev, $rev2)
