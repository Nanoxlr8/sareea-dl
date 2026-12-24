/**
 * "Start with Windows" also means "stay there": a scheduled task of this user looks every five minutes whether Sareea DL
 * still runs, and starts it hidden when it does not (`--keep-alive`). The started copy sees at once whether it is needed:
 * another copy running, or the user having quit on purpose, makes it leave again (main.ts, run-log.ts).
 *
 * schtasks.exe is run by its absolute path with an argument array, and nothing in the task comes from the page.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** Also in build/installer.nsh, which removes the task before an update and when the app is uninstalled. */
export const TASK_NAME = 'Sareea DL keep alive';
export const KEEP_ALIVE_SWITCH = '--keep-alive';

const xml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * No time limit and normal priority, because the process the task starts may stay as the app itself. Then the task counts as
 * running, so it has to be allowed to start another copy next to it: that one finds out whether the first still answers.
 */
export function taskXml(exe: string): string {
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Starts Sareea DL again if it stopped by itself. Switch it off in Sareea DL: Settings, Start with Windows.</Description>
  </RegistrationInfo>
  <Triggers>
    <TimeTrigger>
      <Repetition>
        <Interval>PT5M</Interval>
        <StopAtDurationEnd>false</StopAtDurationEnd>
      </Repetition>
      <StartBoundary>2026-01-01T00:00:00</StartBoundary>
      <Enabled>true</Enabled>
    </TimeTrigger>
  </Triggers>
  <Settings>
    <MultipleInstancesPolicy>Parallel</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>5</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xml(exe)}</Command>
      <Arguments>${KEEP_ALIVE_SWITCH}</Arguments>
    </Exec>
  </Actions>
</Task>
`;
}

/** Runs schtasks.exe; resolves to its exit code. */
export type TaskRunner = (args: string[]) => Promise<number>;

export function systemTaskRunner(): TaskRunner {
  const exe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'schtasks.exe');
  return (args) =>
    new Promise((resolve) => {
      execFile(exe, args, { windowsHide: true, timeout: 20_000 }, (err) => resolve(err ? (typeof err.code === 'number' ? err.code || 1 : 1) : 0));
    });
}

/** Create the task (again: the program may have moved since) or remove it. False when Windows refused. */
export async function setKeepAlive(on: boolean, opts: { exe: string; dataDir: string; run: TaskRunner }): Promise<boolean> {
  if (!on) {
    if ((await opts.run(['/Query', '/TN', TASK_NAME])) !== 0) return true; // there is none
    return (await opts.run(['/Delete', '/TN', TASK_NAME, '/F'])) === 0;
  }
  const file = path.join(opts.dataDir, 'keep-alive.xml');
  try {
    await fs.promises.writeFile(file, '\ufeff' + taskXml(opts.exe), 'utf16le');
    return (await opts.run(['/Create', '/TN', TASK_NAME, '/XML', file, '/F'])) === 0;
  } finally {
    await fs.promises.rm(file, { force: true });
  }
}
