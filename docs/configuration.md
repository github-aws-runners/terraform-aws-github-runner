# Configuration

## Configuration considerations

To be able to support a number of use-cases, the module has quite a lot of configuration options. We tried to choose reasonable defaults. Several examples also show the main cases of how to configure the runners.

- Org vs Repo level. You can configure the module to connect the runners in GitHub on an org level and share the runners in your org, or set the runners on repo level and the module will install the runner to the repo. There can be multiple repos but runners are not shared between repos.
- Multi-Runner module. This modules allows you to create multiple runner configurations with a single webhook and single GitHub App to simplify deployment of different types of runners. Check the detailed module [documentation](modules/public/multi-runner.md) for more information or checkout the [multi-runner example](examples/multi-runner.md).
- Webhook mode, the module can be deployed in `direct` mode or `EventBridge` (Experimental) mode. The `direct` mode is the default and will directly distribute to SQS for the scale-up lambda. The `EventBridge` mode will publish the events to a eventbus, the rule then directs the received events to a dispatch lambda. The dispatch lambda will send the event to the SQS queue. The `EventBridge` mode is the default and allows to have more control over the events and potentially filter them. The `EventBridge` mode can be disabled, messages are sent directed to queues in that case. An example of what the `EventBridge` mode could be used for is building a data lake, build metrics, act on `workflow_job` job started events, etc.
- Linux vs Windows. You can configure the OS types linux and win. Linux will be used by default.
- Reuse vs Ephemeral. By default runners are reused, until detected idle. Once idle they will be removed from the pool. To improve security we are introducing ephemeral runners. Those runners are only used for one job. Ephemeral runners only work in combination with the workflow job event. For ephemeral runners the lambda requests a JIT (just in time) configuration via the GitHub API to register the runner. [JIT configuration](https://docs.github.com/en/actions/security-guides/security-hardening-for-github-actions#using-just-in-time-runners) is limited to ephemeral runners (and currently not supported by GHES). For non-ephemeral runners, a registration token is always requested. In both cases the configuration is made available to the instance via the same SSM parameter. To disable JIT configuration for ephemeral runners set `enable_jit_config` to `false`. We also suggest using a pre-build AMI to improve the start time of jobs for ephemeral runners.
- Job retry (**Beta**). By default the scale-up lambda will discard the message when it is handled. Meaning in the ephemeral use-case an instance is created. The created runner will ask GitHub for a job, no guarantee it will run the job for which it was scaling. Result could be that with small system hick-up the job is keeping waiting for a runner. Enable a pool (org runners) is one option to avoid this problem. Another option is to enable the job retry function. Which will retry the job after a delay for a configured number of times.
- GitHub Cloud vs GitHub Enterprise Server (GHES). The runners support GitHub Cloud (Public GitHub - github.com), GitHub Data Residency instances (ghe.com), and GitHub Enterprise Server. For GHES, we rely on our community for support and testing. We have no capability to test GHES ourselves.
- Spot vs on-demand. The runners use either the EC2 spot or on-demand lifecycle. Runners will be created via the AWS [CreateFleet API](https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_CreateFleet.html). The module (scale up lambda) will request via the CreateFleet API to create instances in one of the subnets and of the specified instance types.
- ARM64 support via Graviton/Graviton2 instance-types. When using the default example or top-level module, specifying `instance_types` that match a Graviton/Graviton 2 (ARM64) architecture (e.g. a1, t4g or any 6th-gen `g` or `gd` type), you must also specify `runner_architecture = "arm64"` and the sub-modules will be automatically configured to provision with ARM64 AMIs and leverage GitHub's ARM64 action runner. See below for more details.
- Disable default labels for the runners (os, architecture and `self-hosted`) can achieve by setting `runner_disable_default_labels` = true. If enabled, the runner will only have the extra labels provided in `runner_extra_labels`. In case you on own start script is used, this configuration parameter needs to be parsed via SSM.

## AWS SSM Parameters

The module uses the AWS System Manager Parameter Store to store configuration for the runners, as well as registration tokens and secrets for the Lambdas. Paths for the parameters can be configured via the variable `ssm_paths`. The location of the configuration parameters is retrieved by the runners via the instance tag `ghr:ssm_config_path`. The following default paths will be used. Tokens or JIT config stored in the token path will be deleted after retrieval by instance, data not deleted after a day will be deleted by a SSM housekeeper lambda. Alternatively you can set `ssm_ttl_seconds.tokens` to attach a native SSM expiration policy to the token / JIT config parameters so SSM deletes leftovers itself after the TTL passes. Be aware that parameter policies require the Advanced parameter tier for every token parameter, which incurs additional costs, and that expiration is enforced asynchronously by SSM. The housekeeper lambda remains active as a backstop.

For the experimental multi-runner configuration, set `multi_runner_config.<lane>.storage_provider.aws.ssm.ttl_seconds.tokens` to configure the token TTL. Stable configurations use `ssm_ttl_seconds.tokens` (under `runner_config` for multi-runner lanes); it is translated to the same nested setting. An omitted TTL leaves native expiration disabled.

The SSM housekeeper collects eligible names across listing pages and sends a `DeleteParameters` request whenever it has 10 names, waiting 350 ms before each batch. Any partial batch is flushed when listing finishes or fails, provided enough runtime remains. It stops listing new pages with less than twenty seconds remaining, reserving time to flush a partial batch, and stops sending delete requests with less than ten seconds remaining, including a time check after the delay. This reduces API calls while pacing each invocation below the default three delete requests per second. The quota is shared across the AWS account and Region, so concurrent housekeepers and other clients can still cause throttling. The AWS SDK retries retryable failures; if a batch still fails, the housekeeper logs it and continues with later batches. Parameters left behind remain eligible for a later scheduled run. Names returned in `InvalidParameters` are logged separately. The configured minimum age still applies, and dry-run mode sends no delete requests.

Each batch logs `Successfully deleted expired runner configuration batch` only for names acknowledged in AWS's `DeletedParameters` response, with `deletedCount`. Sum `deletedCount` to measure confirmed deletions; counting these log entries measures successful batches. The `Runner configuration cleanup summary` log reports parameter counts: `attempted` (submitted names, excluding SDK retries), `deleted` (AWS-confirmed names), `failed` (invalid names or names in failed requests), `skipped` (ineligible entries), and `pending` (buffered names not submitted). It includes `dryRun` and a `status` of `completed`, `runtime-limit`, or `listing-failed`; completed means the scan finished, not that every deletion succeeded. Dry runs report no deletion attempts or successes. Summaries are emitted on normal completion, guarded runtime exits, and listing failures, but cannot be guaranteed after a hard Lambda timeout.

When upgrading the housekeeper Lambda, also apply the Terraform IAM changes granting `ssm:DeleteParameters`; the singular `ssm:DeleteParameter` permission does not authorize batch deletion. Custom IAM policies must grant the batch action for the runner token path as well.

Furthermore, to accommodate larger JIT configurations or other stored values, the module implements automatic tier selection for SSM parameters:

- **Parameter Tiering**: If the size of a parameter's value exceeds 4KB (specifically, 4000 bytes), the module will automatically use the 'Advanced' tier for that SSM parameter. Values smaller than this threshold will use the 'Standard' tier.
- **Cost Implications**: While the 'Standard' tier is generally free for a certain number of parameters and operations, the 'Advanced' tier incurs costs. These costs are typically pro-rated per hour for each parameter stored using the Advanced tier. For detailed and up-to-date pricing, please refer to the [AWS Systems Manager Pricing page](https://aws.amazon.com/systems-manager/pricing/#Parameter_Store).
- **Housekeeping Recommendation**: The last sentence of the "AWS SSM Parameters" section already mentions that "data not deleted after a day will be deleted by a SSM housekeeper lambda." It is crucial to ensure this or a similar housekeeping mechanism is active and correctly configured, especially considering the potential costs associated with 'Advanced' tier parameters. This utility should identify and delete any orphaned parameters to help manage costs and maintain a clean SSM environment.

| Path                                                                      | Description                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ssm_paths.root/var.prefix?/app/`                                         | App secrets used by Lambda's                                                                                                                                                                                                              |
| `ssm_paths.root/var.prefix?/runners/config/<name>`                        | Configuration parameters used by runner start script                                                                                                                                                                                      |
| `ssm_paths.root/var.prefix?/runners/tokens/<ec2-instance-id>`             | Either JIT configuration (ephemeral runners) or registration tokens (non ephemeral runners) generated by the control plane (scale-up lambda), and consumed by the start script on the runner to activate / register the runner.           |
| `ssm_paths.root/var.prefix?/webhook/runner-matcher-config-<hash>-<index>` | Runner matcher config used by webhook to decide the target for the webhook event. Split into one or more parameters. The names change with the content, so a changed config is written to new parameters before the old ones are deleted. |

Available configuration parameters:

| Parameter name           | Description                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------- |
| `agent_mode`             | Indicates if the agent is running in ephemeral mode or not.                                       |
| `disable_default_labels` | Indicates if the default labels for the runners (os, architecture and `self-hosted`) are disabled |
| `enable_cloudwatch`      | Configuration for the cloudwatch agent to stream logging.                                         |
| `run_as`                 | The user used for running the GitHub action runner agent.                                         |
| `token_path`             | The path where tokens are stored.                                                                 |

### Note regarding GitHub App secrets provisioning in SSM

SSM parameters for GitHub App secrets (`webhook_secret`, `key_base64`, `id`) can also be manually created at the SSM path of your choice.

If you opt for this approach, please fill the `*_ssm` attributes of the `github_app` variable as following:

```
github_app = {
    key_base64_ssm     = {
      name = "/your/path/to/ssm/parameter/key-base-64"
      arn = "arn:aws:ssm:::parameter/your/path/to/ssm/parameter/key-base-64"
    }
    id_ssm             = {
      name = "/your/path/to/ssm/parameter/id"
      arn = "arn:aws:ssm:::parameter/your/path/to/ssm/parameter/id"
    }
    webhook_secret_ssm = {
      name = "/your/path/to/ssm/parameter/webhook-secret"
      arn = "arn:aws:ssm:::parameter/your/path/to/ssm/parameter/webhook-secret"
    }
  }
```

Manually creating the SSM parameters that hold the configuration of your GitHub App avoids leaking critical plain text values in your terraform state and version control system. This is a recommended security practice for handling sensitive credentials.

You can read more [over here](examples/external-managed-ssm-secrets.md).

## Encryption

The module supports two scenarios to manage environment secrets and private keys of the Lambda functions.

### Managed KMS key (default)

This is the default, no additional configuration is required.

### Provided KMS key

You have to create and configure you KMS key. The module will use the context with key: `Environment` and value `var.environment` as encryption context.

```hcl
resource "aws_kms_key" "github" {
  is_enabled = true
}

module "runners" {

  ...
  kms_key_arn = aws_kms_key.github.arn
  ...
```

## Pool

The module supports two options for keeping a pool of runners. One is via a pool which only supports org-level runners, the second option is [keeping runners idle](#idle-runners).

The pool is introduced in combination with the ephemeral runners and is primarily meant to ensure if any event is unexpectedly dropped and no runner was created, the pool can pick up the job. The pool is maintained by a lambda. Each time the lambda is triggered a check is performed to ensure the number of idle runners managed by the module matches the expected pool size. If not, the pool will be adjusted. Keep in mind that the scale down function is still active and will terminate instances that are detected as idle.

```hcl
pool_runner_owner = "my-org"                  # Org to which the runners are added
pool_config = [{
  size                         = 20                    # size of the pool
  schedule_expression          = "cron(* * * * ? *)"   # cron expression to trigger the adjustment of the pool
  schedule_expression_timezone = "Australia/Sydney"    # optional time zone (defaults to UTC)
}]
```

The pool is NOT enabled by default and can be enabled by setting at least one object of the pool config list. The [ephemeral example](examples/ephemeral.md) contains configuration options (commented out).

## Idle runners

The module will scale down to zero runners by default. By specifying a `idle_config` config, idle runners can be kept active. The scale down lambda checks if any of the cron expressions matches the current time with a margin of 5 seconds. When there is a match, the number of runners specified in the idle config will be kept active. In case multiple cron expressions match, the first one will be used. Below is an idle configuration for keeping runners active from 9:00am to 5:59pm on working days. The [cron expression generator by Cronhub](https://crontab.cronhub.io/) is a great resource to set up your idle config.

By default, the oldest instances are evicted. This helps keep your environment up-to-date and reduce problems like running out of disk space or RAM. Alternatively, if your older instances have a long-living cache, you can override the `evictionStrategy` to `newest_first` to evict the newest instances first instead.

```hcl
idle_config = [{
   cron             = "* * 9-17 * * 1-5"
   timeZone         = "Europe/Amsterdam"
   idleCount        = 2
   # Defaults to 'oldest_first'
   evictionStrategy = "oldest_first"
}]
```

_**Note**_: When using Windows runners, we recommend keeping a few runners warmed up due to the minutes-long cold start time.

#### Supported config <!-- omit in toc -->

Cron expressions are parsed by [cron-parser](https://github.com/harrisiirak/cron-parser#readme). The supported syntax.

```bash
*    *    *    *    *    *
┬    ┬    ┬    ┬    ┬    ┬
│    │    │    │    │    |
│    │    │    │    │    └ day of week (0 - 7) (0 or 7 is Sun)
│    │    │    │    └───── month (1 - 12)
│    │    │    └────────── day of month (1 - 31)
│    │    └─────────────── hour (0 - 23)
│    └──────────────────── minute (0 - 59)
└───────────────────────── second (0 - 59, optional)
```

For time zones please check [TZ database name column](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones) for the supported values.

### Idle confirmation window <!-- omit in toc -->

Before terminating a runner, the scale-down lambda asks GitHub whether the runner is busy. That busy flag can be stale: it can read `false` for a runner that was assigned a job a few seconds earlier, and in rare cases for a runner that has been executing a job for several minutes. When that happens the lambda terminates an instance mid-job and the job fails with "The runner has received a shutdown signal".

Set `scale_down_idle_confirmation_seconds` to require not-busy readings that span at least the given window before a runner is terminated. On the first not-busy reading the lambda tags the instance with `ghr:idle_detected_at` and defers termination. It terminates only when a later evaluation still reads not-busy and the window has elapsed. Any busy reading in between removes the tag and restarts the window. Use at least one scale-down schedule interval, for example `300` for the default five minute schedule, so that two consecutive evaluations must agree. The trade-off is that a genuinely idle runner lives one extra interval before it is removed.

```hcl
scale_down_idle_confirmation_seconds = 300
```

The default of `0` keeps the previous single-reading behaviour. The `multi_runner_config` equivalent is `runner_config.scale_down_idle_confirmation_seconds`.

### Runners that never register or go offline

Scale-down keeps an instance when it cannot prove that the instance has no GitHub registration. By default an exact runner-name miss is not enough proof, because a custom start script can register a different name. An instance that never registered therefore runs until someone terminates it. This happens, for example, when the pool lambda times out after it launches instances but before it creates their JIT configurations.

Set `scale_down_trust_runner_name = true` when no start script changes the runner name. After the boot grace, scale-down checks the full runner listing for the instance id. If nothing matches, it tags the instance as an orphan. A later sweep checks GitHub again and terminates it.

Scale-down also counts every registered runner against `idle_config`, including a runner that GitHub reports offline. A runner whose process died is then kept as idle capacity that can never take a job. Set `scale_down_remove_offline_runners = true` to remove a runner that is offline and not busy after the boot grace. Removal uses the normal path: a fresh busy check, de-registration, then termination.

```hcl
scale_down_trust_runner_name      = true
scale_down_remove_offline_runners = true
```

Both default to `false`. The `multi_runner_config` equivalents are `runner_config.scale_down_trust_runner_name` and `runner_config.scale_down_remove_offline_runners`.

## Ephemeral runners

You can configure runners to be ephemeral, in which case runners will be used only for one job. The feature should be used in conjunction with listening for the workflow job event. Please consider the following:

- The scale down lambda is still active, and should only remove orphan instances. But there is no strict check in place. So ensure you configure the `minimum_running_time_in_minutes` to a value that is high enough to get your runner booted and connected to avoid it being terminated before executing a job.
- The messages sent from the webhook lambda to the scale-up lambda are by default delayed by SQS, to give available runners a chance to start the job before the decision is made to scale more runners. For ephemeral runners there is no need to wait. Set `delay_webhook_event` to `0`.
- All events in the queue will lead to a new runner created by the lambda. By setting `enable_job_queued_check` to `true` you can enforce a rule of only creating a runner if the event has a correlated queued job. Setting this can avoid creating useless runners. For example, a job getting cancelled before a runner was created or if the job was already picked up by another runner. We suggest using this in combination with a pool.
- Errors related to scaling should be retried via SQS. You can configure `job_queue_retention_in_seconds` and `redrive_build_queue` to tune the behavior. We have no mechanism to avoid events never being processed, which means potentially no runner gets created and the job in GitHub times out in 6 hours.

The example for [ephemeral runners](examples/ephemeral.md) is based on the [default example](examples/default.md). Have look at the diff to see the major configuration differences.

## Job retry (**Beta**)

You can enable the job retry function to retry a job after a delay for a configured number of times. The function is disabled by default. To enable the function set `job_retry.enable` to `true`. The function will check the job status after a delay, and when the is still queued, it will create a new runner. The new runner is created in the same way as the others via the scale-up function. Hence the same configuration applies.

For checking the job status a API call is made to GitHub. Which can exhaust the GitHub API more quickly for larger deployments and cause rate limits. For larger deployment with a lot of frequent jobs having a small pool available could be a better choice. See [Rate Limits and Batch Size Tuning](rate-limits-and-tuning.md) for details on GitHub and AWS rate limits.

The job status check of the retry function is always performed, independent of `enable_job_queued_check`. That setting only applies to the scale-up function. The retry function runs for a small share of the events, so the check saves little API budget when skipped. It also runs up to 15 minutes after the original event, when the job is more likely cancelled or already picked up by another runner, so skipping it would create more unused runners.

The option `job_retry.delay_in_seconds` is the delay before the job status is checked. The delay is increased by the factor `job_retry.delay_backoff` for each attempt. The upper bound for a delay is 900 seconds, which is the max message delay on SQS. The maximum number of attempts is configured via `job_retry.max_attempts`. The delay should be set to a higher value than the time it takes to start a runner.

## Prebuilt Images

This module also allows you to run agents from a prebuilt AMI to gain faster startup times. The module provides several examples to build your own custom AMI. To remove old images, an [AMI housekeeper module](modules/public/ami-housekeeper.md) can be used. See the [AMI examples](ami-examples/index.md) for more details.

## AMI Configuration

> **Note:** By default, a runner AMI update requires a re-apply of the terraform configuration, as the runner AMI ID is looked up by a terraform data source. To avoid this, you can use or `ami.id_ssm_parameter_arn` to have the scale-up lambda dynamically lookup the runner AMI ID from an SSM parameter at instance launch time. Said SSM parameter is managed outside of this module (e.g. by a runner AMI build workflow).

By default, the module will automatically select appropriate AMI images:

- For Linux x64: Amazon Linux 2023 x86_64
- For Linux ARM64: Amazon Linux 2023 ARM64
- For Windows: Windows Server 2022 English Full ECS Optimized

However, you can override these defaults using the `ami` object in two ways:

1. **Using AMI Filters**

You can define filters and owners to look up an AMI. The module will store the AMI ID in an SSM parameter that is managed by the module.

```hcl
ami = {
  filter = {
    name   = ["ubuntu/images/hvm-ssd/ubuntu-jammy-22.04-amd64-*"]
    state  = ["available"]
  }
  owners = ["amazon"]
}
```

2. **Using SSM Parameter**

Provide a parameter in SSM that contains the AMI ID. The parameter should be of type `String` and the module will grant the required lambdas access to this parameter.

```hcl
ami = {
  id_ssm_parameter_arn = "arn:aws:ssm:region:account:parameter/path/to/ami/parameter"
}
```

## AWS Nitro Sandboxes

To use an EC2 runner instance as a [Nitro Sandbox parent](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/nitro-sandboxes-run-firecracker.html), set the launch option for the runner configuration you use:

| Runner configuration | Setting |
| --- | --- |
| Root module | `enable_runner_nitro_enclaves = true` |
| Multi-runner (v1) | `multi_runner_config.<name>.runner_config.enable_runner_nitro_enclaves = true` |
| Multi-runner (v2) | `multi_runner_config.<name>.compute_provider.aws.ec2.nitro_enclaves_enabled = true` |

The option is disabled by default. When enabled, all EC2 instance types in that runner configuration must [support Nitro Sandboxes](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/amazon-ec2-nitro-sandboxes.html#nitro-sandboxes-considerations), and nested virtualization must be disabled.

The option enables Nitro Enclaves on newly launched instances. Prepare the parent AMI with a compatible kernel and Firecracker, reserve a memory pool, and configure sandbox startup in your own bootstrap or workflow. If the parent routes guest traffic, [block the guest from reaching the parent's instance metadata service](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/nitro-sandboxes-run-firecracker.html#nitro-sandboxes-run-firecracker-launch) to protect the parent IAM credentials. The GitHub Actions runner still starts on the parent by default.

## Logging

The module uses [AWS Lambda Powertools](https://awslabs.github.io/aws-lambda-powertools-typescript/latest/) for logging. By default the log level is set to `info`, by setting the log level to `debug` the incoming events of the Lambda are logged as well.

Log messages contains at least the following keys:

- `messages`: The logged messages
- `environment`: The environment prefix provided via Terraform
- `service`: The lambda
- `module`: The TypeScript module writing the log message
- `function-name`: The name of the lambda function (prefix + function name)
- `github`: Depending on the lambda, contains GitHub context
- `runner`: Depending on the lambda, specific context related to the runner

An example log message of the scale-up function:

```json
{
  "level": "INFO",
  "message": "Received event",
  "service": "runners-scale-up",
  "timestamp": "2023-03-20T08:15:27.448Z",
  "xray_trace_id": "1-6418161e-08825c2f575213ef760531bf",
  "module": "scale-up",
  "region": "eu-west-1",
  "environment": "my-linux-x64",
  "aws-request-id": "eef1efb7-4c07-555f-9a67-b3255448ee60",
  "function-name": "my-linux-x64-scale-up",
  "runner": {
    "type": "Repo",
    "owner": "test-runners/multi-runner"
  },
  "github": {
    "event": "workflow_job",
    "workflow_job_id": "1234"
  }
}
```

## Tracing

The distributed architecture of this application can make it difficult to troubleshoot. We support the option to enable tracing for all the lambda functions created by this application. To enable tracing, you can provide the `tracing_config` option inside the root module or inner modules.

This tracing config generates timelines for following events:

- Basic lifecycle of lambda function
- Traces for GitHub API calls (can be configured by capture_http_requests).
- Traces for all AWS SDK calls

This feature has been disabled by default.

### Multiple runner module in your AWS account

The watcher will act on all spot termination notifications and log the ones relevant to the runner module. Therefor we suggest to only deploy the watcher once. You can either deploy the watcher by enabling in one of your deployments or deploy the watcher as a stand alone module.

## Metrics

The module supports metrics (experimental feature) to monitor the system. The metrics are disabled by default. To enable the metrics set `metrics.enable = true`. If set to true, all module managed metrics are used, you can configure them one by one via the `metrics` object. The metrics are created in the namespace `GitHub Runners`.

### Supported metrics

- **GitHubAppRateLimitRemaining**: Remaining rate limit for the GitHub App.
- **JobRetry**: Number of job retries, only relevant when job retry is enabled.
- **SpotInterruptionWarning**: Number of spot interruption warnings received by the termination watcher, only relevant when the termination watcher is enabled.

## Debugging

In case the setup does not work as intended, trace the events through this sequence:

- In the GitHub App configuration, the Advanced page displays all webhook events that were sent.
- In AWS CloudWatch, every lambda has a log group. Look at the logs of the `webhook` and `scale-up` lambdas.
- In AWS SQS you can see messages available or in flight.
- Once an EC2 instance is running, you can connect to it in the EC2 user interface using Session Manager (use `enable_ssm_on_runners = true`). Check the user data script using `cat /var/log/user-data.log`. By default several log files of the instances are streamed to AWS CloudWatch, look for a log group named `<environment>/runners`. In the log group you should see at least the log streams for the user data installation and runner agent.
- Registered instances should show up in the Settings - Actions page of the repository or organization (depending on the installation mode).

## Experimental features

### GitHub Actions runner scale-set orchestration

Scale-set orchestration is an experimental multi-runner v2 provider for
workloads that should use GitHub's runner scale-set message protocol instead of
webhook-driven Lambda scaling. Select it inside the lane's
`multi_runner_config.<name>.orchestration_provider` block and pair it with a
compute provider that implements the scale-set capability contract. The
controller runs as one ECS Fargate task per resolved controller group and
reconciles the configured scale sets continuously.

Use scale-set orchestration when the GitHub scale-set API and a long-lived
controller are the desired ownership model. Continue using webhook
orchestration when the existing `workflow_job` event, SQS, and Lambda lifecycle
are the better fit. The two modes must not manage the same runner lane.

The scale-set module resolves GitHub scale sets by their configured name. When
a named scale set is absent, the controller registers it in the resolved
runner group and reconciles its system labels at runtime. The TypeScript
controller is the component that configures GitHub; Terraform never calls the
GitHub scale-set API. Terraform destroy removes the AWS controller and stops
reconciliation, but does not issue a GitHub delete. The module requires an
explicit controller image, preferably an immutable digest. The task reads GitHub App credentials
and optional discovery-cache values from SSM but does not write discovered IDs
back to SSM. See the [scale-set provider reference](https://github.com/github-aws-runners/terraform-aws-github-runner/blob/main/modules/orchestration-providers/scale-set/README.md)
for the complete input schema.

#### Scale-set options and defaults

Set these values under
`global_config_orchestration_provider.scale_set`. Per-lane scale-set values
under `multi_runner_config.<lane>.orchestration_provider.scale_set` override
the corresponding lane settings. The controller image is represented as
optional in the Terraform type for normalization, but validation requires a
non-empty value; use an immutable digest.

| Option | Default | Purpose |
| --- | --- | --- |
| `grouping.strategy` | `compute_provider` | Pack reconcilers by compute-provider type; use `runner_config` or `custom` to create narrower task/IAM boundaries. |
| `container.image` | none; required | Controller image reference. Prefer a release digest. |
| `container.user` | `10001:10001` | Numeric non-root UID/GID used by the application container. |
| `container.health_port` | `8080` | ECS health-check port. |
| `container.health_path` | `/healthz` | ECS liveness endpoint; `/readyz` is an application readiness signal. |
| `container.health_check_command` | `null` | Use the image health check unless an explicit ECS command is required. |
| `container.health_check_interval` / `timeout` / `retries` | `30` / `5` / `3` | ECS container health-check timing. |
| `container.health_check_start_period` | `30` | Startup grace period for the ECS health check. |
| `container.health_stale_after_seconds` | `180` | Controller health staleness threshold. |
| `container.shutdown_timeout_seconds` | `110` | Controller shutdown grace period. |
| `container.session_close_timeout_seconds` | `10` | Message-session close timeout. |
| `container.reconnect_initial_backoff_seconds` / `max` | `1` / `30` | Bounds for reconnect backoff. |
| `container.stop_timeout_seconds` | `120` | ECS container stop timeout. |
| `config_store.path_prefix` / `tier` | derived / `Standard` | SSM path prefix and parameter tier for non-secret reconciler configuration. |
| `ecs.cluster.mode` | `managed` | Create a cluster or use an external cluster. |
| `ecs.cluster.container_insights` | `true` | Enable ECS container insights on a managed cluster. |
| `ecs.task.cpu` / `memory` | `512` / `1024` | Fargate task CPU units and memory MiB. |
| `ecs.task.cpu_architecture` | `X86_64` | Fargate task architecture. |
| `ecs.task.ephemeral_storage` | `null` | Use the Fargate platform default unless a size is supplied. |
| `ecs.service.platform_version` | `LATEST` | ECS Fargate platform version. |
| `ecs.iam.path` / `permissions_boundary` | `/` / `null` | IAM role path and optional permissions boundary. |
| `network.vpc_id` / `subnet_ids` | required | Private subnets in which the controller service runs. |
| `network.https_egress.ipv4_cidrs` | `0.0.0.0/0` | Default HTTPS reachability; restrict through GitHub Meta API ranges, NAT, firewall, or proxy as required. |
| `network.https_egress.ipv6_cidrs` | `[]` | IPv6 HTTPS egress destinations. |
| `logging.retention_in_days` / `kms_key_id` | `180` / `null` | CloudWatch log retention and optional customer-managed KMS key ID, alias, or ARN. |
| `logging.log_group_class` | `STANDARD` | CloudWatch log-group class. |
| `tags` | `{}` | Tags applied to scale-set resources. |

The scale-set lane itself defaults to `runner.group_name = "Default"`,
`runner.min_runners = 0`, `runner.max_runners = 10`, and
`runner.boot_time_in_minutes = 10`. Configure the GitHub scope, scale-set
name, runner owner, and GitHub App SSM references in the lane; credential values
are not placed in the controller manifest.

The [multi-runner scale-set example](multi-runner-scale-set.md) shows how these
provider-specific settings coexist with webhook lanes in the same v2
`multi_runner_config` map.

### macOS Runners

This feature is in early stage and should be considered experimental. The module supports macOS-based GitHub Actions self-hosted runners on AWS EC2 Mac instances (`mac1.metal`, `mac2.metal`, `mac2-m2.metal`). macOS runners require dedicated hosts due to Apple's licensing requirements and have longer boot times (6–20 minutes). Set `runner_os = "osx"` and `use_dedicated_host = true` to enable. See the full [macOS Runners documentation](mac-runners.md) for details.

### Termination watcher

This feature is in early stage and therefore disabled by default. To enable the watcher, set `instance_termination_watcher.enable = true`.

The termination watcher is currently watching for spot terminations. The module only takes events into account for instances tagged with `ghr:environment` by default, when the module is deployed as part of one of the main modules (root or multi-runner). The module can also be deployed stand-alone, in this case, the tag filter needs to be tuned.

### Termination notification

The watcher is listening for spot termination warnings and creates a log message and optionally a metric. The watcher is disabled by default. The feature is enabled once the watcher is enabled. It can be disabled explicitly by setting `instance_termination_watcher.features.enable_spot_termination_handler = false`.

- Logs: The module will log all termination notifications. For each warning it will look up instance details and log the environment, instance type and time the instance is running, as well as some other details.
- Metrics: Metrics are disabled by default, in order to avoid costs. Once enabled a metric will be created for each warning with at least dimensions for the environment and instance type. The metric name space can be configured via the variables. The metric name used is `SpotInterruptionWarning`.

### Termination handler

!!! warning
This feature will only work once CloudTrail is enabled.

The termination handler is listening for spot terminations by capturing the `BidEvictedEvent` via CloudTrail. The handler will log and optionally create a metric for each termination. The intent is to enhance the logic to inform the user about the termination via the GitHub Job or Workflow run. The feature is disabled by default. The feature is enabled once the watcher is enabled. It can be disabled explicitly by setting `instance_termination_watcher.features.enable_spot_termination_handler = false`.

- Logs: The module will log all termination notifications. For each warning it will look up instance details and log the environment, instance type and time the instance is running, as well as some other details.
- Metrics: Metrics are disabled by default, in order to avoid costs. Once enabled a metric will be created for each termination with at least dimensions for the environment and instance type. THe metric name space can be configured via the variables. The metric name used is `SpotTermination`.

### Log example (both warnings and terminations)

Below is an example of the log messages created.

```
{
    "level": "INFO",
    "message": "Received spot notification for ${metricName}",
    "environment": "default",
    "instanceId": "i-0039b8826b3dcea55",
    "instanceType": "c5.large",
    "instanceLaunchTime": "2024-03-15T08:10:34.000Z",
    "instanceRunningTimeInSeconds": 68,
    "tags": [
        {
            "Key": "ghr:environment",
            "Value": "default"
        }
        ... all tags ...
    ]
}
```

### Dynamic Labels

[!WARNING]
**Security implication:** Dynamic labels are extracted from the `runs-on` labels in incoming `workflow_job` webhook events. These labels originate from what
users define in their workflow files. Any user with permission to create or modify workflows can inject arbitrary EC2 configuration values — including instance types, AMI IDs, subnet IDs, EBS volumes, placement settings, and more. Unless constrained with `aws_dynamic_labels_policy` in the root module, or `matcherConfig.awsDynamicLabelsPolicy` when configuring matcher entries directly, these values are not validated against label-specific rules before being passed to the EC2 CreateFleet API. This means a malicious or careless workflow author could, for example:

- Launch expensive instance types (e.g., `p5.48xlarge`) to inflate costs
- Override the AMI (`ghr-ec2-image-id`) to boot a compromised image
- Target specific subnets (`ghr-ec2-subnet-id`) to escape network boundaries
- Set arbitrarily large EBS volumes (`ghr-ec2-ebs-volume-size:10000`)

**Only enable this feature in repositories where you trust all workflow contributors.** Consider combining it with [GitHub branch protection
rules](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-a-branch-rule/about-branch-rules) and required reviews for workflow file changes.

`blocked_keys` and `restricted_keys` work like a blocklist: any key not on the list is allowed. If GitHub adds a new key later, or a key is simply left off the list, it stays allowed until someone notices and blocks it. `allowed_keys` (below) works the other way: only the listed keys are allowed, everything else is blocked. `allowed_keys` fits best when only a small, known set of keys is needed.

This feature is in early stage and therefore disabled by default. To enable dynamic labels, set `enable_dynamic_labels = true`.

Dynamic labels allow workflow authors to pass arbitrary metadata and EC2 instance overrides directly from the `runs-on` labels in their GitHub Actions workflows. All labels prefixed with `ghr-` are treated as dynamic labels. A deterministic hash of all `ghr-` prefixed labels is computed and used for runner matching, ensuring that each unique combination of dynamic labels routes to the correct runner configuration.

Dynamic labels serve two purposes:

1. **Custom identity / restriction labels (`ghr-<key>:<value>`)** — Any `ghr-` prefixed label that is _not_ `ghr-ec2-` acts as a custom identity label. These can represent a unique job ID, a team name, a cost center, an environment tag, or any arbitrary restriction. They do not affect EC2 configuration but are included in the label hash, guaranteeing unique runner matching per combination.
2. **EC2 override labels (`ghr-ec2-<key>:<value>`)** — Labels prefixed with `ghr-ec2-` are parsed by the scale-up lambda to dynamically configure the EC2 launch request. For EC2 Fleet launches this can include instance type, vCPU/memory requirements, GPU/accelerator specs, EBS volumes, placement, and networking. For dedicated-host launches, only labels that map to `RunInstances` launch parameters are applied. This eliminates the need to create separate runner configurations for each hardware combination.

#### How it works

When `enable_dynamic_labels` is enabled, the webhook and scale-up lambdas inspect the `runs-on` labels of incoming `workflow_job` events. Labels starting with `ghr-ec2-` are parsed into an EC2 override configuration that is applied to the [CreateFleet](https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_CreateFleet.html) API call, or to supported [RunInstances](https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_RunInstances.html) parameters when `use_dedicated_host = true`. All other `ghr-` prefixed labels are carried through as custom identity labels. A deterministic hash of **all** `ghr-` prefixed labels (both custom and EC2) is used to ensure consistent and unique runner matching.

#### Configuration

[!IMPORTANT]
This change renames `ec2_dynamic_labels_policy` to `aws_dynamic_labels_policy`. Before upgrading, rename the
root module input and rename `matcherConfig.ec2DynamicLabelsPolicy` to `matcherConfig.awsDynamicLabelsPolicy`
in `runner_matcher_config` or `multi_runner_config`. Terraform object validation rejects the legacy attribute
names.

Deny-list, using `blocked_keys`/`restricted_keys` (unlisted keys are allowed):

```hcl
module "runners" {
  source = "github-aws-runners/github-runners/aws"

  ...
  enable_dynamic_labels = true
  aws_dynamic_labels_policy = {
    blocked_keys = ["image-id", "subnet-id"]

    restricted_keys = {
      "instance-type" = {
        allowed = ["m5.*", "c5.*"]
        denied  = ["m5.metal"]
      }

      "ebs-volume-size" = {
        max = 200
      }
    }
  }
  ...
}
```

Allow-list, using `allowed_keys` (unlisted keys are rejected):

```hcl
module "runners" {
  source = "github-aws-runners/github-runners/aws"

  ...
  enable_dynamic_labels = true
  aws_dynamic_labels_policy = {
    allowed_keys = ["instance-type", "ebs-volume-size"]

    restricted_keys = {
      "instance-type" = {
        allowed = ["m5.*", "c5.*"]
      }
      "ebs-volume-size" = {
        max = 200
      }
    }
  }
  ...
}
```

The root module variable is named `aws_dynamic_labels_policy`. The webhook matcher config receives the same policy under `matcherConfig.awsDynamicLabelsPolicy`. If you configure `runner_matcher_config` or `multi_runner_config.matcherConfig` directly, use `awsDynamicLabelsPolicy` for this policy.

The policy is evaluated by dynamic label key:

1. If `allowed_keys` is set (non-empty), any key not listed there is rejected.
2. Keys in `blocked_keys` are always rejected.
3. Keys in `restricted_keys` are allowed only when their value passes the rule.
4. A key not listed anywhere above is allowed.

Use only one of `allowed_keys` or `blocked_keys` in the same policy, not both. Setting both is an error: `terraform plan`/`apply` will fail. If a policy with both somehow still reaches the dispatcher (for example, someone edited the SSM parameter by hand), it rejects every dynamic label instead of guessing which list to use.

Policy keys use the dynamic label suffix, not the full label. For example, use `instance-type` for `ghr-ec2-instance-type`.

#### Custom identity labels

Any label matching `ghr-<key>:<value>` (where `<key>` does **not** start with `ec2-`) is a custom identity label. These labels have no effect on EC2 instance configuration but are included in the runner matching hash. Use them to:

- Assign a **unique job identity** so each workflow run targets a dedicated runner (e.g., `ghr-job-id:abc123`).
- Apply **team or cost-center restrictions** (e.g., `ghr-team:platform`, `ghr-cost-center:eng-42`).
- Tag runners with **environment or deployment context** (e.g., `ghr-env:staging`, `ghr-region:us-west-2`).
- Enforce **any custom constraint** that differentiates one runner request from another.

```yaml
jobs:
  deploy:
    runs-on:
      - self-hosted
      - linux
      - ghr-team:platform
      - ghr-env:staging
      - ghr-job-id:${{ github.run_id }}
```

In the example above, the three `ghr-` labels produce a unique hash, ensuring this job is matched to a runner created specifically for this combination. No EC2 overrides are applied — the runner uses the default fleet configuration.

#### EC2 override labels

Labels using the format `ghr-ec2-<key>:<value>` override EC2 launch configuration. Values with multiple items use semicolon-separated lists, for example `ghr-ec2-cpu-manufacturers:intel;amd`. Comma is reserved as a runner label separator, so do not use comma inside dynamic `ghr-*` labels.

For default EC2 Fleet launches (`use_dedicated_host = false`), labels in this section are parsed into the `CreateFleet` request. Basic fleet overrides, placement, and block device labels are sent as launch template overrides where EC2 Fleet accepts them. Instance requirement labels become `InstanceRequirements`; pricing labels set either the fleet override price (`ghr-ec2-max-price`) or instance requirement price preferences.

When `use_dedicated_host = true`, runner instances are launched with `RunInstances` instead of EC2 Fleet. In this mode:

- Labels marked `Yes` in the Dedicated host column are forwarded to `RunInstances`.
- Labels marked `No` in the Dedicated host column are Fleet-only and are not applied.
- Use `ghr-ec2-instance-type` to select a concrete instance type for dedicated hosts.

##### Basic Fleet Overrides

| Label                                | Description                | Example value    | EC2 Fleet | Dedicated host |
| ------------------------------------ | -------------------------- | ---------------- | --------- | -------------- |
| `ghr-ec2-instance-type:<type>`       | Set specific instance type | `c5.xlarge`      | Yes       | Yes            |
| `ghr-ec2-capacity-type:<type>`       | Set the capacity type      | `on-demand`      | Yes       | No             |
| `ghr-ec2-max-price:<price>`          | Set maximum spot price     | `0.10`           | Yes       | No             |
| `ghr-ec2-subnet-id:<id>`             | Set subnet ID              | `subnet-abc123`  | Yes       | Yes            |
| `ghr-ec2-availability-zone:<zone>`   | Set availability zone      | `us-east-1a`     | Yes       | Yes            |
| `ghr-ec2-availability-zone-id:<id>`  | Set availability zone ID   | `use1-az1`       | Yes       | Yes            |
| `ghr-ec2-weighted-capacity:<number>` | Set weighted capacity      | `2`              | Yes       | No             |
| `ghr-ec2-priority:<number>`          | Set launch priority        | `1`              | Yes       | No             |
| `ghr-ec2-image-id:<ami-id>`          | Override AMI ID            | `ami-0abcdef123` | Yes       | Yes            |

##### Capacity type

`ghr-ec2-capacity-type` selects spot or on-demand for the runner created for a job. It overrides `instance_target_capacity_type` of the runner configuration. Only `spot` and `on-demand` are accepted. Any other value is rejected and the job is not retried.

- With `use_dedicated_host = true` the label is ignored, because `RunInstances` does not support spot. A `spot` value writes a warning to the log.
- `ghr-ec2-max-price` only applies to spot. It is not passed to the fleet request when the capacity type is `on-demand`.
- On-demand failover (`enable_on_demand_failover_for_errors`) follows the capacity type of the request. It applies to jobs that use spot and never to jobs that use on-demand.
- Tags for spot requests are defined in the launch template, and only when the default capacity type is spot without on-demand failover. A spot request created for a job that overrides the capacity type in another configuration does not get these tags.

To allow only spot, restrict the key in the dynamic labels policy:

```hcl
aws_dynamic_labels_policy = {
  restricted_keys = {
    "capacity-type" = {
      allowed = ["spot"]
    }
  }
}
```

##### Instance Requirements — vCPU & Memory

| Label                                      | Description                     | Example value | EC2 Fleet | Dedicated host |
| ------------------------------------------ | ------------------------------- | ------------- | --------- | -------------- |
| `ghr-ec2-vcpu-count-min:<number>`          | Minimum vCPU count              | `4`           | Yes       | No             |
| `ghr-ec2-vcpu-count-max:<number>`          | Maximum vCPU count              | `16`          | Yes       | No             |
| `ghr-ec2-memory-mib-min:<number>`          | Minimum memory in MiB           | `16384`       | Yes       | No             |
| `ghr-ec2-memory-mib-max:<number>`          | Maximum memory in MiB           | `65536`       | Yes       | No             |
| `ghr-ec2-memory-gib-per-vcpu-min:<number>` | Min memory per vCPU ratio (GiB) | `2`           | Yes       | No             |
| `ghr-ec2-memory-gib-per-vcpu-max:<number>` | Max memory per vCPU ratio (GiB) | `8`           | Yes       | No             |

##### Instance Requirements — CPU & Performance

| Label                                    | Description                                                                    | Example value          | EC2 Fleet | Dedicated host |
| ---------------------------------------- | ------------------------------------------------------------------------------ | ---------------------- | --------- | -------------- |
| `ghr-ec2-cpu-manufacturers:<list>`       | CPU manufacturers (semicolon-separated: `intel`, `amd`, `amazon-web-services`) | `intel;amd`            | Yes       | No             |
| `ghr-ec2-instance-generations:<list>`    | Instance generations (semicolon-separated)                                     | `current`              | Yes       | No             |
| `ghr-ec2-excluded-instance-types:<list>` | Exclude instance types (semicolon-separated)                                   | `t2.micro;t3.nano`     | Yes       | No             |
| `ghr-ec2-allowed-instance-types:<list>`  | Allow only specific instance types (semicolon-separated)                       | `c5.xlarge;c5.2xlarge` | Yes       | No             |
| `ghr-ec2-burstable-performance:<value>`  | Burstable performance (`included`, `excluded`, `required`)                     | `excluded`             | Yes       | No             |
| `ghr-ec2-bare-metal:<value>`             | Bare metal (`included`, `excluded`, `required`)                                | `excluded`             | Yes       | No             |

##### Instance Requirements — Accelerators / GPU

| Label                                               | Description                                                                                       | Example value | EC2 Fleet | Dedicated host |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------- | --------- | -------------- |
| `ghr-ec2-accelerator-types:<list>`                  | Accelerator types (semicolon-separated: `gpu`, `fpga`, `inference`)                               | `gpu`         | Yes       | No             |
| `ghr-ec2-accelerator-count-min:<number>`            | Minimum accelerator count                                                                         | `1`           | Yes       | No             |
| `ghr-ec2-accelerator-count-max:<number>`            | Maximum accelerator count                                                                         | `4`           | Yes       | No             |
| `ghr-ec2-accelerator-manufacturers:<list>`          | Accelerator manufacturers (semicolon-separated: `nvidia`, `amd`, `amazon-web-services`, `xilinx`) | `nvidia`      | Yes       | No             |
| `ghr-ec2-accelerator-names:<list>`                  | Specific accelerator names (semicolon-separated)                                                  | `t4;v100`     | Yes       | No             |
| `ghr-ec2-accelerator-total-memory-mib-min:<number>` | Min accelerator total memory in MiB                                                               | `8192`        | Yes       | No             |
| `ghr-ec2-accelerator-total-memory-mib-max:<number>` | Max accelerator total memory in MiB                                                               | `32768`       | Yes       | No             |

##### Instance Requirements — Network & Storage

| Label                                              | Description                                             | Example value | EC2 Fleet | Dedicated host |
| -------------------------------------------------- | ------------------------------------------------------- | ------------- | --------- | -------------- |
| `ghr-ec2-network-interface-count-min:<number>`     | Min network interfaces                                  | `1`           | Yes       | No             |
| `ghr-ec2-network-interface-count-max:<number>`     | Max network interfaces                                  | `4`           | Yes       | No             |
| `ghr-ec2-network-bandwidth-gbps-min:<number>`      | Min network bandwidth in Gbps                           | `10`          | Yes       | No             |
| `ghr-ec2-network-bandwidth-gbps-max:<number>`      | Max network bandwidth in Gbps                           | `25`          | Yes       | No             |
| `ghr-ec2-local-storage:<value>`                    | Local storage (`included`, `excluded`, `required`)      | `required`    | Yes       | No             |
| `ghr-ec2-local-storage-types:<list>`               | Local storage types (semicolon-separated: `hdd`, `ssd`) | `ssd`         | Yes       | No             |
| `ghr-ec2-total-local-storage-gb-min:<number>`      | Min total local storage in GB                           | `100`         | Yes       | No             |
| `ghr-ec2-total-local-storage-gb-max:<number>`      | Max total local storage in GB                           | `500`         | Yes       | No             |
| `ghr-ec2-baseline-ebs-bandwidth-mbps-min:<number>` | Min baseline EBS bandwidth in Mbps                      | `1000`        | Yes       | No             |
| `ghr-ec2-baseline-ebs-bandwidth-mbps-max:<number>` | Max baseline EBS bandwidth in Mbps                      | `5000`        | Yes       | No             |

##### Placement

| Label                                             | Description                              | Example value      | EC2 Fleet | Dedicated host |
| ------------------------------------------------- | ---------------------------------------- | ------------------ | --------- | -------------- |
| `ghr-ec2-placement-group-name:<name>`             | Placement group name                     | `my-cluster-group` | Yes       | Yes            |
| `ghr-ec2-placement-group-id:<id>`                 | Placement group ID                       | `pg-abc123`        | Yes       | Yes            |
| `ghr-ec2-placement-tenancy:<value>`               | Tenancy (`default`, `dedicated`, `host`) | `dedicated`        | Yes       | Yes            |
| `ghr-ec2-placement-host-id:<id>`                  | Dedicated host ID                        | `h-abc123`         | Yes       | Yes            |
| `ghr-ec2-placement-affinity:<value>`              | Affinity (`default`, `host`)             | `host`             | Yes       | Yes            |
| `ghr-ec2-placement-partition-number:<number>`     | Partition number                         | `1`                | Yes       | Yes            |
| `ghr-ec2-placement-availability-zone:<zone>`      | Placement availability zone              | `us-east-1a`       | Yes       | Yes            |
| `ghr-ec2-placement-availability-zone-id:<id>`     | Placement availability zone ID           | `use1-az1`         | Yes       | Yes            |
| `ghr-ec2-placement-spread-domain:<domain>`        | Spread domain                            | `my-domain`        | Yes       | Yes            |
| `ghr-ec2-placement-host-resource-group-arn:<arn>` | Host resource group ARN                  | `arn:aws:...`      | Yes       | Yes            |

##### Block Device Mappings (EBS)

| Label                                         | Description                                                | Example value | EC2 Fleet | Dedicated host |
| --------------------------------------------- | ---------------------------------------------------------- | ------------- | --------- | -------------- |
| `ghr-ec2-block-device-name:<name>`            | Block device name                                          | `/dev/sda1`   | Yes       | Yes            |
| `ghr-ec2-ebs-volume-size:<size>`              | EBS volume size in GB                                      | `100`         | Yes       | Yes            |
| `ghr-ec2-ebs-volume-type:<type>`              | EBS volume type (`gp2`, `gp3`, `io1`, `io2`, `st1`, `sc1`) | `gp3`         | Yes       | Yes            |
| `ghr-ec2-ebs-iops:<number>`                   | EBS IOPS                                                   | `3000`        | Yes       | Yes            |
| `ghr-ec2-ebs-throughput:<number>`             | EBS throughput in MB/s (gp3 only)                          | `125`         | Yes       | Yes            |
| `ghr-ec2-ebs-encrypted:<boolean>`             | EBS encryption (`true`, `false`)                           | `true`        | Yes       | Yes            |
| `ghr-ec2-ebs-kms-key-id:<id>`                 | KMS key ID for encryption                                  | `key-abc123`  | Yes       | Yes            |
| `ghr-ec2-ebs-delete-on-termination:<boolean>` | Delete on termination (`true`, `false`)                    | `true`        | Yes       | Yes            |
| `ghr-ec2-ebs-snapshot-id:<id>`                | Snapshot ID for EBS volume                                 | `snap-abc123` | Yes       | Yes            |
| `ghr-ec2-block-device-virtual-name:<name>`    | Virtual device name (ephemeral storage)                    | `ephemeral0`  | Yes       | Yes            |
| `ghr-ec2-block-device-no-device:<string>`     | Suppresses device mapping                                  | `true`        | Yes       | Yes            |

##### Pricing & Advanced

| Label                                                                      | Description                                                       | Example value | EC2 Fleet | Dedicated host |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------- | --------- | -------------- |
| `ghr-ec2-spot-max-price-percentage-over-lowest-price:<number>`             | Spot max price as % over lowest price                             | `20`          | Yes       | No             |
| `ghr-ec2-on-demand-max-price-percentage-over-lowest-price:<number>`        | On-demand max price as % over lowest price                        | `10`          | Yes       | No             |
| `ghr-ec2-max-spot-price-as-percentage-of-optimal-on-demand-price:<number>` | Max spot price as % of optimal on-demand                          | `50`          | Yes       | No             |
| `ghr-ec2-require-hibernate-support:<boolean>`                              | Require hibernate support (`true`, `false`)                       | `true`        | Yes       | No             |
| `ghr-ec2-require-encryption-in-transit:<boolean>`                          | Require encryption in-transit (`true`, `false`)                   | `true`        | Yes       | No             |
| `ghr-ec2-baseline-performance-factors-cpu-reference-families:<list>`       | CPU baseline performance reference families (semicolon-separated) | `c5;m5`       | Yes       | No             |

#### Examples

Custom identity labels only — unique runner per job run:

```yaml
jobs:
  deploy:
    runs-on:
      - self-hosted
      - linux
      - ghr-job-id:${{ github.run_id }}
```

Specific instance type with a larger EBS volume:

```yaml
jobs:
  build:
    runs-on:
      - self-hosted
      - linux
      - ghr-ec2-instance-type:c5.2xlarge
      - ghr-ec2-ebs-volume-size:200
      - ghr-ec2-ebs-volume-type:gp3
```

Attribute-based instance selection with Intel or AMD CPUs:

```yaml
jobs:
  test:
    runs-on:
      - self-hosted
      - linux
      - ghr-ec2-vcpu-count-min:2
      - ghr-ec2-vcpu-count-max:8
      - ghr-ec2-memory-mib-min:8192
      - ghr-ec2-cpu-manufacturers:intel;amd
      - ghr-ec2-burstable-performance:excluded
```

#### Considerations

- This feature requires `enable_dynamic_labels = true` in your Terraform configuration.
- When using `ghr-ec2-instance-type`, the fleet request uses a direct instance type override. When using `ghr-ec2-vcpu-count-*`, `ghr-ec2-memory-mib-*`, or other instance requirement labels, the fleet request uses [attribute-based instance type selection](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-fleet-attribute-based-instance-type-selection.html).
- Labels are parsed at the scale-up lambda level — they do not change after the instance is launched.
- A deterministic hash of all `ghr-` prefixed labels (both custom identity and EC2 override) is used for runner matching. Different label combinations produce different hashes, ensuring each unique set of requirements gets its own runner.
- Dynamic `ghr-` labels can contain letters, numbers, `.`, `_`, `/`, `-`, `:`, and `;`. Comma is not allowed because it is reserved as a runner label separator.
- GitHub runner labels are copied to EC2 as comma-separated values in `ghr:runner_labels` tags, capped at five label tags (`ghr:runner_labels` through `ghr:runner_labels:5`) to avoid consuming too many of the EC2 50 tags per resource. The comma-separated label value is split across those EC2 tags when it exceeds the tag value length limit.
- Multiple EBS labels apply to the same (first) block device mapping. If you need more complex block device configurations, use a custom AMI or launch template instead.
- This feature is compatible with both org-level and repo-level runners, spot and on-demand instances, and ephemeral and non-ephemeral runners.
- Be mindful of the security implications: enabling this feature allows workflow authors to influence EC2 instance configuration via `ghr-ec2-` labels. Ensure your IAM policies and subnet configurations provide appropriate guardrails.

### EventBridge

This module can be deployed in `EventBridge` mode. The `EventBridge` mode will publish an event to an eventbus. Within the eventbus, there is a target rule set, sending events to the dispatch lambda. The `EventBridge` mode is enabled by default.

Example to extend the EventBridge:

```hcl

module "runners" {
  source = "github-aws-runners/github-runners/aws"

  ...
  eventbridge = {
    enable = false
  }
  ...
}

locals {
  event_bus_name = module.runners.webhook.eventbridge.event_bus.name
}

resource "aws_cloudwatch_event_rule" "example" {
  name           = "${local.prefix}-github-events-all"
  description    = "Capture all GitHub events"
  event_bus_name = local.event_bus_name
  event_pattern  = <<EOF
{
  "source": [{
    "prefix": "github"
  }]
}
EOF
}

resource "aws_cloudwatch_event_target" "main" {
  rule           = aws_cloudwatch_event_rule.example.name
  arn            = <arn of target>
  event_bus_name = local.event_bus_name
  role_arn       = aws_iam_role.event_rule_firehose_role.arn
}

data "aws_iam_policy_document" "event_rule_firehose_role" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["events.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "event_rule_role" {
  name               = "${local.prefix}-eventbridge-github-rule"
  assume_role_policy = data.aws_iam_policy_document.event_rule_firehose_role.json
}

data aws_iam_policy_document firehose_stream {
  statement {
    INSERT_YOUR_POLICY_HERE_TO_ACCESS_THE_TARGET
  }
}

resource "aws_iam_role_policy" "event_rule_firehose_role" {
  name = "target-event-rule-firehose"
  role = aws_iam_role.event_rule_firehose_role.name
  policy = data.aws_iam_policy_document.firehose_stream.json
}
```
