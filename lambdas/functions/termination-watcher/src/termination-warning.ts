import { createChildLogger, getTracedAWSV3Client } from '@aws-github-runner/aws-powertools-util';
import { TerminationWatcherEvent } from './types';
import { EC2Client, Instance } from '@aws-sdk/client-ec2';
import { Config } from './ConfigResolver';
import { tagFilter, getInstances } from './ec2';
import { metricEvent } from './metric-event';
import { deregisterRunner } from './deregister';
import { stopRunner } from './stop-runner';

const logger = createChildLogger('termination-warning');

async function handle(event: TerminationWatcherEvent, config: Config): Promise<void> {
  logger.debug('Received spot notification warning:', { event });
  const ec2 = getTracedAWSV3Client(new EC2Client({ region: process.env.AWS_REGION }));
  const instances = await getInstances(ec2, [event.detail['instance-id']]);
  logger.debug('Received spot notification warning for:', { instances });

  await createMetricForInstances(instances, event, config);
}

async function createMetricForInstances(
  instances: Instance[],
  event: TerminationWatcherEvent,
  config: Config,
): Promise<void> {
  for (const instance of instances) {
    const matchFilter = tagFilter(instance, config.tagFilters);

    if (matchFilter) {
      const isSpotInterruption = event['detail-type'] === 'EC2 Spot Instance Interruption Warning';
      const metricName = isSpotInterruption && config.createSpotWarningMetric ? 'SpotInterruptionWarning' : undefined;
      metricEvent(instance, event, metricName, logger);
      if (isSpotInterruption) {
        // Stop the job first: deregistration is refused (422) while the runner is busy.
        await stopRunner(instance, config);
      }
      await deregisterRunner(instance, config);
    } else {
      logger.debug(
        `Received spot termination notification warning but ` +
          `details are not available or instance not matching the tag filster (${config.tagFilters}).`,
      );
    }
  }
}

export { handle };
