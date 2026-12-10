mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = {
      account_id = "123456789012"
    }
  }

  mock_data "aws_partition" {
    defaults = {
      partition = "aws"
    }
  }

  mock_data "aws_region" {
    defaults = {
      region = "eu-west-1"
    }
  }

  mock_data "aws_iam_policy_document" {
    defaults = {
      json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}"
    }
  }

  mock_resource "aws_iam_role" {
    defaults = {
      arn = "arn:aws:iam::123456789012:role/test-role"
    }
  }

  mock_resource "aws_cloudwatch_event_bus" {
    defaults = {
      arn = "arn:aws:events:eu-west-1:123456789012:event-bus/test"
    }
  }

  mock_resource "aws_cloudwatch_event_rule" {
    defaults = {
      arn = "arn:aws:events:eu-west-1:123456789012:rule/test"
    }
  }

  mock_resource "aws_lambda_function" {
    defaults = {
      arn = "arn:aws:lambda:eu-west-1:123456789012:function:test"
    }
  }

  mock_resource "aws_sqs_queue" {
    defaults = {
      arn = "arn:aws:sqs:eu-west-1:123456789012:test"
    }
  }

  mock_resource "aws_s3_bucket" {
    defaults = {
      arn = "arn:aws:s3:::test-lambda-artifacts"
      id  = "test-lambda-artifacts"
    }
  }

  mock_resource "aws_apigatewayv2_api" {
    defaults = {
      execution_arn = "arn:aws:execute-api:eu-west-1:123456789012:test"
    }
  }
}

mock_provider "random" {}
mock_provider "null" {}

variables {
  aws_region    = "eu-west-1"
  prefix        = "test"
  aws_partition = "aws"

  global_config_github = {
    app = {
      key_base64      = "experimental-app-key"
      id              = "experimental-app-id"
      installation_id = "experimental-app-installation"
      webhook_secret  = "experimental-webhook-secret"
    }
  }

  global_config_lambda = {
    artifact = {
      s3 = {
        bucket = "test-lambda-artifacts"
      }
    }
  }

  global_config_orchestration_provider = {
    webhook = {
      lambda = {
        artifact = {
          s3 = {
            key = "runners.zip"
          }
        }
        webhook = {
          artifact = {
            s3 = {
              key = "webhook.zip"
            }
          }
        }
      }
    }
  }

  global_config_storage_provider = {
    aws = {
      ssm = {
        housekeeper = {
          lambda = {
            artifact = {
              s3 = {
                key = "runners.zip"
              }
            }
          }
        }
      }
    }
  }

  global_config_compute_provider = {
    aws = {
      ec2 = {
        runner_binaries = {
          syncer = {
            artifact = {
              s3 = {
                key = "runner-binaries-syncer.zip"
              }
            }
          }
        }
      }
    }
  }
}

run "v1_stable_inputs_translate_into_effective_base" {
  command = plan

  variables {
    vpc_id     = "vpc-stable"
    subnet_ids = ["subnet-stable"]

    github_app = {
      key_base64_ssm = {
        arn  = "arn:aws:ssm:eu-west-1:123456789012:parameter/tests/github-app/key"
        name = "/tests/github-app/key"
      }
      id_ssm = {
        arn  = "arn:aws:ssm:eu-west-1:123456789012:parameter/tests/github-app/id"
        name = "/tests/github-app/id"
      }
      webhook_secret_ssm = {
        arn  = "arn:aws:ssm:eu-west-1:123456789012:parameter/tests/github-app/webhook-secret"
        name = "/tests/github-app/webhook-secret"
      }
    }

    lambda_s3_bucket      = "test-lambda-artifacts"
    runners_lambda_zip    = "README.md"
    runners_lambda_s3_key = "runners.zip"
    webhook_lambda_s3_key = "webhook.zip"
    syncer_lambda_s3_key  = "runner-binaries-syncer.zip"

    tags = {
      source = "v1"
    }

    global_config = {
      tags = {
        source = "v2-must-not-leak"
      }
    }

    multi_runner_config = {
      stable = {
        runner_config = {
          runner_os             = "linux"
          runner_architecture   = "x64"
          instance_types        = ["m5.large"]
          runners_maximum_count = 2
          runner_group_name     = "v1-lane"
        }
        matcherConfig = {
          labelMatchers = [["self-hosted", "linux", "x64"]]
        }
      }
    }
  }

  assert {
    condition = (
      !local.use_v2_config
      && local.normalized_config.tags.source == "v1"
      && keys(local.resolved_config.multi_runner_config) == ["stable"]
      && local.resolved_config.tags.source == "v1"
      && local.resolved_config.multi_runner_config["stable"].runner.os == "linux"
      && local.resolved_config.multi_runner_config["stable"].runner.architecture == "x64"
      && local.resolved_config.multi_runner_config["stable"].runner.group_name == "v1-lane"
      && local.resolved_config.multi_runner_config["stable"].orchestration_provider.webhook.runner.maximum_count == 2
      && toset(local.resolved_config.multi_runner_config["stable"].compute_provider.aws.ec2.instance_types) == toset(["m5.large"])
      && toset(local.effective_config.multi_runner_config["stable"].runner.labels) == toset(["linux", "self-hosted", "x64"])
      && !local.effective_config.multi_runner_config["stable"].compute_provider.aws.ec2.runner_stop_on_spot_interruption_enabled
    )
    error_message = "Stable v1 inputs must translate into the effective experimental base without leaking v2 globals."
  }

  assert {
    condition = (
      keys(module.runners) == ["stable"]
      && length(module.runner_configs) == 0
      && keys(output.runners_map) == ["stable"]
      && length(output.runners_map_v2) == 0
    )
    error_message = "Stable v1 configurations must route through module.runners and not the experimental runner-config module."
  }
}

run "v1_runner_stop_on_spot_interruption_translates_to_ec2_config" {
  command = plan

  variables {
    vpc_id     = "vpc-stable"
    subnet_ids = ["subnet-stable"]

    github_app = {
      key_base64_ssm = {
        arn  = "arn:aws:ssm:eu-west-1:123456789012:parameter/tests/github-app/key"
        name = "/tests/github-app/key"
      }
      id_ssm = {
        arn  = "arn:aws:ssm:eu-west-1:123456789012:parameter/tests/github-app/id"
        name = "/tests/github-app/id"
      }
      webhook_secret_ssm = {
        arn  = "arn:aws:ssm:eu-west-1:123456789012:parameter/tests/github-app/webhook-secret"
        name = "/tests/github-app/webhook-secret"
      }
    }

    lambda_s3_bucket      = "test-lambda-artifacts"
    runners_lambda_zip    = "README.md"
    runners_lambda_s3_key = "runners.zip"
    webhook_lambda_s3_key = "webhook.zip"
    syncer_lambda_s3_key  = "runner-binaries-syncer.zip"

    tags = {
      source = "v1"
    }

    global_config = {
      tags = {
        source = "v2-must-not-leak"
      }
    }

    multi_runner_config = {
      stable = {
        runner_config = {
          runner_os             = "linux"
          runner_architecture   = "x64"
          instance_types        = ["m5.large"]
          runners_maximum_count = 2
          runner_group_name     = "v1-lane"

          enable_runner_stop_on_spot_interruption = true
        }
        matcherConfig = {
          labelMatchers = [["self-hosted", "linux", "x64"]]
        }
      }
    }
  }

  assert {
    condition     = local.effective_config.multi_runner_config["stable"].compute_provider.aws.ec2.runner_stop_on_spot_interruption_enabled
    error_message = "enable_runner_stop_on_spot_interruption must translate into compute_provider.aws.ec2.runner_stop_on_spot_interruption_enabled."
  }
}

run "v1_runner_type_with_dynamic_labels_gets_on_demand_override_launch_template" {
  command = plan

  variables {
    vpc_id     = "vpc-stable"
    subnet_ids = ["subnet-stable"]

    github_app = {
      key_base64_ssm = {
        arn  = "arn:aws:ssm:eu-west-1:123456789012:parameter/tests/github-app/key"
        name = "/tests/github-app/key"
      }
      id_ssm = {
        arn  = "arn:aws:ssm:eu-west-1:123456789012:parameter/tests/github-app/id"
        name = "/tests/github-app/id"
      }
      webhook_secret_ssm = {
        arn  = "arn:aws:ssm:eu-west-1:123456789012:parameter/tests/github-app/webhook-secret"
        name = "/tests/github-app/webhook-secret"
      }
    }

    lambda_s3_bucket      = "test-lambda-artifacts"
    runners_lambda_zip    = "README.md"
    runners_lambda_s3_key = "runners.zip"
    webhook_lambda_s3_key = "webhook.zip"
    syncer_lambda_s3_key  = "runner-binaries-syncer.zip"

    multi_runner_config = {
      stable = {
        runner_config = {
          runner_os             = "linux"
          runner_architecture   = "x64"
          instance_types        = ["m5.large"]
          runners_maximum_count = 2
          runner_group_name     = "v1-lane"
        }
        matcherConfig = {
          labelMatchers       = [["self-hosted", "linux", "x64"]]
          enableDynamicLabels = true
        }
      }
    }
  }

  assert {
    condition = (
      module.runners["stable"].lambda_scale_up.environment[0].variables["ON_DEMAND_OVERRIDE_LAUNCH_TEMPLATE_NAME"] != ""
    )
    error_message = "A stable (v1) runner type with dynamic labels enabled must get an on-demand-override launch template, the same as the experimental v2 path."
  }
}


run "v2_inputs_resolve_lane_over_global" {
  command = plan

  variables {
    experimental_features = ["multi-runner-v2"]

    tags = {
      source = "v1-must-not-leak"
    }

    global_config = {
      tags = {
        source = "v2"
      }
      runner = {
        os           = "linux"
        architecture = "arm64"
        group_name   = "global-group"
      }
    }

    global_config_compute_provider = {
      aws = {
        ec2 = {
          vpc_id     = "vpc-global"
          subnet_ids = ["subnet-global"]
          instance_termination_watcher = {
            features = {
              runner_deregistration = {
                enabled = false
              }
              spot_termination_handler = {
                enabled = false
              }
              spot_termination_notification_watcher = {
                enabled = false
              }
            }
          }
          runner_binaries = {
            enabled = false
            syncer = {
              artifact = {
                s3 = {
                  key = "runner-binaries-syncer.zip"
                }
              }
            }
          }
        }
      }
    }

    global_config_observability = {
      metrics = {
        enabled = true
        metric = {
          github_app_rate_limit = {
            enabled = false
          }
          job_retry = {
            enabled = false
          }
        }
      }
    }

    global_config_orchestration_provider = {
      webhook = {
        eventbridge = {
          enabled = false
        }
        lambda = {
          artifact = {
            s3 = {
              key = "global-runners.zip"
            }
          }
          webhook = {
            artifact = {
              s3 = {
                key = "global-webhook.zip"
              }
            }
          }
        }
      }
    }

    global_config_storage_provider = {
      aws = {
        ssm = {
          housekeeper = {
            lambda = {
              artifact = {
                s3 = {
                  key = "global-housekeeper.zip"
                }
              }
            }
          }
        }
      }
    }

    multi_runner_config = {
      lane = {
        runner = {
          group_name = "lane-group"
        }
        orchestration_provider = {
          webhook = {
            job_retry = {
              enabled = true
              lambda = {
                reserved_concurrent_executions = 3
              }
            }
            matcherConfig = {
              labelMatchers          = [["self-hosted", "linux", "arm64"]]
              dynamic_labels_enabled = true
            }
          }
        }
        observability = {
          metrics = {
            enabled = false
            metric = {
              github_app_rate_limit = {
                enabled = true
              }
              job_retry = {
                enabled = true
              }
            }
          }
        }
        storage_provider = {
          aws = {
            ssm = {
              housekeeper = {
                lambda = {
                  artifact = {
                    s3 = {
                      key = "lane-housekeeper.zip"
                    }
                  }
                }
              }
            }
          }
        }
        compute_provider = {
          aws = {
            ec2 = {
              instance_types                = ["c7g.large"]
              subnet_ids                    = ["subnet-lane"]
              on_demand_failover_for_errors = ["InsufficientInstanceCapacity"]
            }
          }
        }
      }
    }
  }

  assert {
    condition = (
      local.use_v2_config
      && local.normalized_config.tags.source == "v2"
      && toset(keys(local.resolved_config.multi_runner_config)) == toset(["lane"])
      && local.resolved_config.tags.source == "v2"
      && local.resolved_config.multi_runner_config["lane"].runner.os == "linux"
      && local.resolved_config.multi_runner_config["lane"].runner.architecture == "arm64"
      && local.resolved_config.multi_runner_config["lane"].runner.group_name == "lane-group"
      && local.resolved_config.multi_runner_config["lane"].compute_provider.aws.ec2.vpc_id == "vpc-global"
      && toset(local.resolved_config.multi_runner_config["lane"].compute_provider.aws.ec2.subnet_ids) == toset(["subnet-lane"])
      && local.resolved_config.multi_runner_config["lane"].orchestration_provider.webhook.matcherConfig.dynamic_labels_enabled
      && local.resolved_config.multi_runner_config["lane"].orchestration_provider.webhook.job_retry.enabled
      && local.resolved_config.multi_runner_config["lane"].orchestration_provider.webhook.job_retry.lambda.reserved_concurrent_executions == 3
      && !local.resolved_config.multi_runner_config["lane"].observability.metrics.enabled
      && local.resolved_config.multi_runner_config["lane"].observability.metrics.metric.github_app_rate_limit.enabled
      && local.resolved_config.multi_runner_config["lane"].observability.metrics.metric.job_retry.enabled
      && tolist(local.resolved_config.multi_runner_config["lane"].compute_provider.aws.ec2.on_demand_failover_for_errors) == tolist(["InsufficientInstanceCapacity"])
      && !local.resolved_config.orchestration_provider.webhook.eventbridge.enabled
      && !local.resolved_config.compute_provider.aws.ec2.instance_termination_watcher.features.spot_termination_handler.enabled
      && !local.resolved_config.compute_provider.aws.ec2.instance_termination_watcher.features.spot_termination_notification_watcher.enabled
      && !local.resolved_config.compute_provider.aws.ec2.instance_termination_watcher.features.runner_deregistration.enabled
      && local.resolved_config.multi_runner_config["lane"].storage_provider.aws.ssm.housekeeper.lambda.artifact.zip == null
      && local.resolved_config.multi_runner_config["lane"].storage_provider.aws.ssm.housekeeper.lambda.artifact.s3.key == "lane-housekeeper.zip"
      && toset(local.effective_config.multi_runner_config["lane"].runner.labels) == toset(["arm64", "linux", "self-hosted"])
    )
    error_message = "v2 inputs must resolve lane overrides before v2 global defaults."
  }

  assert {
    condition = (
      length(module.runners) == 0
      && keys(module.runner_configs) == ["lane"]
      && length(output.runners_map) == 0
      && keys(output.runners_map_v2) == ["lane"]
      && keys(aws_sqs_queue.queued_builds) == ["lane"]
      && keys(aws_sqs_queue_policy.build_queue_policy) == ["lane"]
    )
    error_message = "Experimental v2 configurations must route through module.runner_configs and skip the legacy runners module."
  }

  assert {
    condition = (
      module.runner_configs["lane"].scale_up.lambda.environment[0].variables["ON_DEMAND_OVERRIDE_LAUNCH_TEMPLATE_NAME"] != ""
    )
    error_message = "A runner config with dynamic labels enabled must get an on-demand-override launch template name, even when on_demand_failover_for_errors is also configured, since override-variant creation is driven solely by the plan-known override-enabled flag."
  }
}

run "v2_runner_type_with_dynamic_labels_gets_on_demand_override_launch_template" {
  command = plan

  variables {
    experimental_features = ["multi-runner-v2"]

    global_config_compute_provider = {
      aws = {
        ec2 = {
          vpc_id     = "vpc-v2"
          subnet_ids = ["subnet-v2"]
          runner_binaries = {
            enabled = false
          }
        }
      }
    }
    multi_runner_config = {
      lane = {
        orchestration_provider = {
          webhook = {
            matcherConfig = {
              labelMatchers          = [["self-hosted", "linux", "x64"]]
              dynamic_labels_enabled = true
            }
          }
        }
        compute_provider = {
          aws = {
            ec2 = {
              instance_types = ["m5.large"]
              binaries_syncer = {
                enabled = false
              }
            }
          }
        }
      }
    }
  }

  assert {
    condition = (
      module.runner_configs["lane"].scale_up.lambda.environment[0].variables["ON_DEMAND_OVERRIDE_LAUNCH_TEMPLATE_NAME"] != ""
    )
    error_message = "An experimental (v2) runner type with dynamic labels enabled and no on-demand failover must get an on-demand-override launch template."
  }
}

run "v2_inputs_do_not_require_legacy_arguments" {
  command = plan

  variables {
    experimental_features = ["multi-runner-v2"]

    global_config_compute_provider = {
      aws = {
        ec2 = {
          vpc_id     = "vpc-v2"
          subnet_ids = ["subnet-v2"]
          runner_binaries = {
            enabled = false
          }
        }
      }
    }
    multi_runner_config = {
      lane = {
        orchestration_provider = {
          webhook = {
            job_retry = {
              enabled = true
            }
            matcherConfig = {
              labelMatchers = [["self-hosted", "linux", "x64"]]
            }
          }
        }
        runner = {
          os           = "linux"
          architecture = "x64"
        }
        compute_provider = {
          aws = {
            ec2 = {
              instance_types = ["m5.large"]
              binaries_syncer = {
                enabled = false
              }
            }
          }
        }
      }
    }
  }

  assert {
    condition = (
      local.use_v2_config
      && keys(module.runner_configs) == ["lane"]
      && length(module.runners) == 0
      && local.resolved_config.multi_runner_config["lane"].compute_provider.aws.ec2.vpc_id == "vpc-v2"
      && local.resolved_config.multi_runner_config["lane"].orchestration_provider.webhook.job_retry.enabled
      && local.resolved_config.multi_runner_config["lane"].orchestration_provider.webhook.job_retry.lambda.reserved_concurrent_executions == null
    )
    error_message = "The v2 interface must work without the stable v1 GitHub App, VPC, subnet, or runner configuration inputs."
  }

  assert {
    condition = (
      module.runner_configs["lane"].scale_up.lambda.environment[0].variables["ON_DEMAND_OVERRIDE_LAUNCH_TEMPLATE_NAME"] == ""
    )
    error_message = "A runner config without dynamic labels enabled must not surface an on-demand-override launch template name."
  }
}

run "v2_inputs_require_experimental_feature" {
  command = plan

  expect_failures = [terraform_data.validate_v1]

  variables {
    vpc_id     = "vpc-stable"
    subnet_ids = ["subnet-stable"]

    github_app = {
      key_base64     = "stable-app-key"
      id             = "stable-app-id"
      webhook_secret = "stable-webhook-secret"
    }

    lambda_s3_bucket      = "test-lambda-artifacts"
    runners_lambda_zip    = "README.md"
    runners_lambda_s3_key = "runners.zip"
    webhook_lambda_s3_key = "webhook.zip"
    syncer_lambda_s3_key  = "runner-binaries-syncer.zip"

    multi_runner_config = {
      lane = {}
    }
  }
}

run "v2_inputs_reject_legacy_runner_config" {
  command = plan

  expect_failures = [terraform_data.validate_v2]

  variables {
    experimental_features = ["multi-runner-v2"]

    global_config_compute_provider = {
      aws = {
        ec2 = {
          vpc_id     = "vpc-v2"
          subnet_ids = ["subnet-v2"]
          runner_binaries = {
            enabled = false
          }
        }
      }
    }

    multi_runner_config = {
      lane = {
        runner_config = {
          runner_os                     = "linux"
          runner_architecture           = "x64"
          instance_types                = ["m5.large"]
          runners_maximum_count         = 1
          enable_runner_binaries_syncer = false
          vpc_id                        = "vpc-legacy"
          subnet_ids                    = ["subnet-legacy"]
        }
        matcherConfig = {
          labelMatchers = [["self-hosted", "linux", "x64"]]
        }
      }
    }
  }
}

run "scale_set_only_lane_omits_webhook_queues" {
  command = plan

  override_resource {
    target = module.ssm.aws_ssm_parameter.github_app_id
    values = {
      arn = "arn:aws:ssm:eu-west-1:123456789012:parameter/github-action-runners/test/app/github_app_id"
    }
  }

  override_resource {
    target = module.ssm.aws_ssm_parameter.github_app_key_base64
    values = {
      arn = "arn:aws:ssm:eu-west-1:123456789012:parameter/github-action-runners/test/app/github_app_key_base64"
    }
  }

  override_resource {
    target = module.ssm.aws_ssm_parameter.github_app_installation_id
    values = {
      arn = "arn:aws:ssm:eu-west-1:123456789012:parameter/github-action-runners/test/app/github_app_installation_id"
    }
  }

  variables {
    experimental_features = ["multi-runner-v2"]

    global_config_github = {
      app = {
        key_base64      = "experimental-app-key"
        id              = "experimental-app-id"
        installation_id = "experimental-app-installation"
        webhook_secret  = "experimental-webhook-secret"
      }
      runner_owner              = "example"
      runner_registration_level = "organization"
    }

    global_config_orchestration_provider = {
      webhook = {
        eventbridge = {
          enabled = false
        }
        lambda = {
          artifact = {
            s3 = {
              key = "scale-runners.zip"
            }
          }
          webhook = {
            artifact = {
              s3 = {
                key = "scale-webhook.zip"
              }
            }
          }
        }
      }
      scale_set = {
        container = {
          image = "ghcr.io/github-aws-runners/terraform-aws-github-runner-scale-set-service@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        }
        network = {
          vpc_id     = "vpc-scale-set"
          subnet_ids = ["subnet-scale-set"]
        }
      }
    }

    multi_runner_config = {
      scale = {
        runner = {
          os           = "linux"
          architecture = "x64"
        }
        orchestration_provider = {
          webhook = null
          scale_set = {
            name = "scale-only"
          }
        }
        compute_provider = {
          aws = {
            ec2 = {
              instance_types = ["m5.large"]
              vpc_id         = "vpc-scale-set"
              subnet_ids     = ["subnet-scale-set"]
              binaries_syncer = {
                enabled = false
              }
            }
          }
        }
      }
    }
  }

  assert {
    condition = (
      local.resolved_config.multi_runner_config["scale"].orchestration_provider.webhook == null
      && local.resolved_config.multi_runner_config["scale"].orchestration_provider.scale_set.name == "scale-only"
      && keys(aws_sqs_queue.queued_builds) == []
      && keys(aws_sqs_queue_policy.build_queue_policy) == []
      && keys(aws_sqs_queue.queued_builds_dlq) == []
      && keys(aws_sqs_queue_policy.build_queue_dlq_policy) == []
      && length(module.orchestration_scale_set) == 1
    )
    error_message = "A scale-set-only lane must not create or access webhook SQS resources."
  }
}

run "mixed_webhook_and_scale_set_lanes_create_webhook_queues_only_for_webhook" {
  command = plan

  override_resource {
    target = module.ssm.aws_ssm_parameter.github_app_id
    values = {
      arn = "arn:aws:ssm:eu-west-1:123456789012:parameter/github-action-runners/test/app/github_app_id"
    }
  }

  override_resource {
    target = module.ssm.aws_ssm_parameter.github_app_key_base64
    values = {
      arn = "arn:aws:ssm:eu-west-1:123456789012:parameter/github-action-runners/test/app/github_app_key_base64"
    }
  }

  override_resource {
    target = module.ssm.aws_ssm_parameter.github_app_installation_id
    values = {
      arn = "arn:aws:ssm:eu-west-1:123456789012:parameter/github-action-runners/test/app/github_app_installation_id"
    }
  }

  variables {
    experimental_features = ["multi-runner-v2"]

    global_config_github = {
      app = {
        key_base64      = "experimental-app-key"
        id              = "experimental-app-id"
        installation_id = "experimental-app-installation"
        webhook_secret  = "experimental-webhook-secret"
      }
      runner_owner              = "example"
      runner_registration_level = "organization"
    }

    global_config_orchestration_provider = {
      webhook = {
        eventbridge = {
          enabled = false
        }
        lambda = {
          artifact = {
            s3 = {
              key = "mixed-runners.zip"
            }
          }
          webhook = {
            artifact = {
              s3 = {
                key = "mixed-webhook.zip"
              }
            }
          }
        }
      }
      scale_set = {
        container = {
          image = "ghcr.io/github-aws-runners/terraform-aws-github-runner-scale-set-service@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        }
        network = {
          vpc_id     = "vpc-scale-set"
          subnet_ids = ["subnet-scale-set"]
        }
      }
    }

    multi_runner_config = {
      webhook = {
        orchestration_provider = {
          webhook = {
            matcherConfig = {
              labelMatchers = [["self-hosted", "linux", "x64"]]
            }
          }
          scale_set = null
        }
        compute_provider = {
          aws = {
            ec2 = {
              instance_types = ["m5.large"]
              vpc_id         = "vpc-webhook"
              subnet_ids     = ["subnet-webhook"]
              binaries_syncer = {
                enabled = false
              }
            }
          }
        }
      }
      scale = {
        orchestration_provider = {
          webhook = null
          scale_set = {
            name = "scale-mixed"
          }
        }
        compute_provider = {
          aws = {
            ec2 = {
              instance_types = ["m5.large"]
              vpc_id         = "vpc-scale-set"
              subnet_ids     = ["subnet-scale-set"]
              binaries_syncer = {
                enabled = false
              }
            }
          }
        }
      }
    }
  }

  assert {
    condition = (
      keys(aws_sqs_queue.queued_builds) == ["webhook"]
      && keys(aws_sqs_queue_policy.build_queue_policy) == ["webhook"]
      && keys(module.runner_configs) == ["scale", "webhook"]
    )
    error_message = "Mixed provider lanes must create webhook queues only for the webhook lane while routing both lanes through v2 runner configs."
  }
}

run "scale_set_lane_requires_owner_for_non_enterprise_registration" {
  command = plan

  plan_options {
    target = [terraform_data.validate_v2]
  }

  variables {
    experimental_features = ["multi-runner-v2"]

    global_config_github = {
      app = {
        key_base64     = "experimental-app-key"
        id             = "experimental-app-id"
        webhook_secret = "experimental-webhook-secret"
      }
      runner_registration_level = "organization"
    }

    multi_runner_config = {
      scale = {
        orchestration_provider = {
          webhook = null
          scale_set = {
            name = "scale-missing-owner"
          }
        }
        runner = {
          os           = "linux"
          architecture = "x64"
        }
        compute_provider = {
          aws = {
            ec2 = {
              instance_types = ["m5.large"]
              vpc_id         = "vpc-scale-set"
              subnet_ids     = ["subnet-scale-set"]
            }
          }
        }
      }
    }
  }

  expect_failures = [terraform_data.validate_v2]
}

run "scale_set_lane_requires_installation_id" {
  command = plan

  plan_options {
    target = [terraform_data.validate_v2]
  }

  variables {
    experimental_features = ["multi-runner-v2"]

    global_config_github = {
      app = {
        key_base64     = "experimental-app-key"
        id             = "experimental-app-id"
        webhook_secret = "experimental-webhook-secret"
      }
      runner_owner              = "example"
      runner_registration_level = "organization"
    }

    multi_runner_config = {
      scale = {
        runner = {
          os           = "linux"
          architecture = "x64"
        }
        orchestration_provider = {
          webhook = null
          scale_set = {
            name = "scale-missing-installation"
          }
        }
        compute_provider = {
          aws = {
            ec2 = {
              instance_types = ["m5.large"]
              vpc_id         = "vpc-scale-set"
              subnet_ids     = ["subnet-scale-set"]
            }
          }
        }
      }
    }
  }

  expect_failures = [terraform_data.validate_v2]
}

run "scale_set_queue_for_each_keys_are_plan_known" {
  command = plan

  plan_options {
    target = [aws_sqs_queue.queued_builds, aws_sqs_queue.queued_builds_dlq]
  }

  variables {
    experimental_features = ["multi-runner-v2"]

    global_config_orchestration_provider = {
      scale_set = {
        container = {
          image = "ghcr.io/github-aws-runners/terraform-aws-github-runner-scale-set-service@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        }
        network = {
          vpc_id     = "vpc-scale-set"
          subnet_ids = ["subnet-scale-set"]
        }
      }
    }

    multi_runner_config = {
      scale = {
        orchestration_provider = {
          webhook = null
          scale_set = {
            name = "scale-plan-known"
          }
        }
        compute_provider = {
          aws = {
            ec2 = {
              instance_types = ["m5.large"]
              vpc_id         = "vpc-scale-set"
              subnet_ids     = ["subnet-scale-set"]
              binaries_syncer = {
                enabled = false
              }
            }
          }
        }
      }
    }
  }

  assert {
    condition = (
      keys(aws_sqs_queue.queued_builds) == []
      && keys(aws_sqs_queue.queued_builds_dlq) == []
    )
    error_message = "Webhook queue for_each keys must be known and empty for a scale-set-only plan."
  }
}

run "v2_lane_requires_exactly_one_orchestration_provider" {
  command = plan

  plan_options {
    target = [terraform_data.validate_v2]
  }

  variables {
    experimental_features = ["multi-runner-v2"]

    multi_runner_config = {
      missing = {
        orchestration_provider = {}
        compute_provider = {
          aws = {
            ec2 = {
              instance_types = ["m5.large"]
              vpc_id         = "vpc-missing-provider"
              subnet_ids     = ["subnet-missing-provider"]
            }
          }
        }
      }
    }
  }

  expect_failures = [terraform_data.validate_v2]
}

run "v2_lane_rejects_multiple_orchestration_providers" {
  command = plan

  plan_options {
    target = [terraform_data.validate_v2]
  }

  variables {
    experimental_features = ["multi-runner-v2"]

    multi_runner_config = {
      multiple = {
        orchestration_provider = {
          webhook = {}
          scale_set = {
            name = "multiple-providers"
          }
        }
        compute_provider = {
          aws = {
            ec2 = {
              instance_types = ["m5.large"]
              vpc_id         = "vpc-multiple-providers"
              subnet_ids     = ["subnet-multiple-providers"]
            }
          }
        }
      }
    }
  }

  expect_failures = [terraform_data.validate_v2]
}
