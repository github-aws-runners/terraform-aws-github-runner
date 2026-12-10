import { Instance } from '@aws-sdk/client-ec2';
import { SSMClient, SendCommandCommand } from '@aws-sdk/client-ssm';
import { createChildLogger, getTracedAWSV3Client } from '@aws-github-runner/aws-powertools-util';
import type { Config } from './ConfigResolver';

const logger = createChildLogger('stop-runner');

export const SPOT_INTERRUPTION_FLAG_FILE = '/run/github-runner-spot-interruption';

export const LINUX_DOCUMENT = 'AWS-RunShellScript';
export const WINDOWS_DOCUMENT = 'AWS-RunPowerShellScript';

// Always exits 0, also when there is no listener (idle runner, runner not started yet).
const LINUX_COMMANDS = [
  `touch ${SPOT_INTERRUPTION_FLAG_FILE} || true`,
  'pkill -INT -x Runner.Listener || true',
  'exit 0',
];

const WINDOWS_COMMANDS = [
  'New-Item -ItemType File -Force -Path "$env:ProgramData\\github-runner-spot-interruption" | Out-Null',
  'Stop-Process -Name Runner.Listener -ErrorAction SilentlyContinue',
  'exit 0',
];

/**
 * Asks the runner on the interrupted instance to stop via SSM Run Command, so the running job is
 * cancelled and reported to GitHub before the instance is reclaimed. Fire and forget: the command
 * completion is not awaited and errors never propagate (the caller still deregisters the runner).
 */
export async function stopRunner(instance: Instance, config: Config): Promise<void> {
  if (!config.stopRunnerOnSpotInterruption) {
    return;
  }

  const instanceId = instance.InstanceId;
  if (!instanceId) {
    logger.warn('Instance ID is missing, cannot stop runner');
    return;
  }

  const isWindows = instance.Platform === 'Windows';

  try {
    const ssm = getTracedAWSV3Client(new SSMClient({ region: process.env.AWS_REGION }));
    const result = await ssm.send(
      new SendCommandCommand({
        InstanceIds: [instanceId],
        DocumentName: isWindows ? WINDOWS_DOCUMENT : LINUX_DOCUMENT,
        Comment: 'Stop GitHub runner on spot interruption',
        Parameters: { commands: isWindows ? WINDOWS_COMMANDS : LINUX_COMMANDS },
      }),
    );
    logger.info('Sent stop runner command for spot interruption', {
      instanceId,
      commandId: result.Command?.CommandId,
      document: isWindows ? WINDOWS_DOCUMENT : LINUX_DOCUMENT,
    });
  } catch (error) {
    logger.warn('Failed to send stop runner command, continuing with deregistration', {
      instanceId,
      error: error as Error,
    });
  }
}
