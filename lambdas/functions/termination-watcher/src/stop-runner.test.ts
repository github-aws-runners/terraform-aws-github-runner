import { Instance } from '@aws-sdk/client-ec2';
import { SSMClient, SendCommandCommand } from '@aws-sdk/client-ssm';
import { mockClient } from 'aws-sdk-client-mock';
import 'aws-sdk-client-mock-jest';
import { describe, it, expect, beforeEach } from 'vitest';
import { stopRunner } from './stop-runner';
import type { Config } from './ConfigResolver';

const ssmMock = mockClient(SSMClient);

const config: Config = {
  createSpotWarningMetric: true,
  createSpotTerminationMetric: false,
  tagFilters: { 'ghr:environment': 'test' },
  prefix: 'runners',
  enableRunnerDeregistration: true,
  stopRunnerOnSpotInterruption: true,
  ghesApiUrl: '',
};

const linux: Instance = { InstanceId: 'i-abcd1111' };

describe('stopRunner', () => {
  beforeEach(() => {
    ssmMock.reset();
    ssmMock.on(SendCommandCommand).resolves({ Command: { CommandId: 'cmd-1' } });
  });

  it('sends nothing when disabled', async () => {
    await stopRunner(linux, { ...config, stopRunnerOnSpotInterruption: false });
    expect(ssmMock).not.toHaveReceivedCommand(SendCommandCommand);
  });

  it('sends the shell script to a linux instance', async () => {
    await stopRunner(linux, config);
    expect(ssmMock).toHaveReceivedCommandTimes(SendCommandCommand, 1);
    expect(ssmMock).toHaveReceivedCommandWith(SendCommandCommand, {
      InstanceIds: ['i-abcd1111'],
      DocumentName: 'AWS-RunShellScript',
      Parameters: {
        commands: [
          'touch /run/github-runner-spot-interruption || true',
          'pkill -INT -x Runner.Listener || true',
          'exit 0',
        ],
      },
    });
  });

  it('uses the PowerShell document for a windows instance', async () => {
    await stopRunner({ ...linux, Platform: 'Windows' }, config);
    expect(ssmMock).toHaveReceivedCommandWith(SendCommandCommand, {
      InstanceIds: ['i-abcd1111'],
      DocumentName: 'AWS-RunPowerShellScript',
    });
  });

  it('does not throw when SSM fails', async () => {
    ssmMock.on(SendCommandCommand).rejects(new Error('InvalidInstanceId'));
    await expect(stopRunner(linux, config)).resolves.toBeUndefined();
  });

  it('sends nothing without an instance id', async () => {
    await stopRunner({}, config);
    expect(ssmMock).not.toHaveReceivedCommand(SendCommandCommand);
  });
});
