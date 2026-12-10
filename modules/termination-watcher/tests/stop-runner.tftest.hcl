mock_provider "aws" {
  mock_data "aws_iam_policy_document" { defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" } }
  mock_resource "aws_iam_role" { defaults = { arn = "arn:aws:iam::123456789012:role/test" } }
  mock_resource "aws_lambda_function" { defaults = { arn = "arn:aws:lambda:eu-west-1:123456789012:function:test" } }
  mock_resource "aws_cloudwatch_event_rule" { defaults = { arn = "arn:aws:events:eu-west-1:123456789012:rule/test" } }
  mock_resource "aws_sqs_queue" { defaults = { arn = "arn:aws:sqs:eu-west-1:123456789012:test", url = "https://sqs.eu-west-1.amazonaws.com/123456789012/test" } }
}

variables {
  config = {
    prefix                       = "test"
    s3_bucket                    = "artifacts"
    s3_key                       = "termination-watcher.zip"
    runtime                      = "nodejs24.x"
    timeout                      = 60
    memory_size                  = 256
    architecture                 = "arm64"
    tag_filters                  = { "ghr:environment" = "test" }
    features                     = { enable_spot_termination_handler = false, enable_spot_termination_notification_watcher = true }
    enable_runner_deregistration = false
  }
}

run "disabled_by_default_has_no_ssm_send_command_policy" {
  command = plan

  assert {
    condition     = length(local.stop_runner_env_vars) == 0 && !local.stop_runner_on_spot_interruption
    error_message = "The stop runner env var must not be set by default."
  }

  assert {
    condition     = local.config._stop_runner_on_interruption == false
    error_message = "The notification module must not create the SendCommand policy by default."
  }
}

run "enabled_grants_scoped_send_command" {
  command = plan

  variables {
    config = {
      prefix                           = "test"
      s3_bucket                        = "artifacts"
      s3_key                           = "termination-watcher.zip"
      runtime                          = "nodejs24.x"
      tag_filters                      = { "ghr:environment" = "test" }
      features                         = { enable_spot_termination_handler = false, enable_spot_termination_notification_watcher = true }
      enable_runner_deregistration     = false
      stop_runner_on_spot_interruption = true
    }
  }

  assert {
    condition     = local.config._stop_runner_on_interruption == true
    error_message = "The notification module must create the SendCommand policy."
  }

  assert {
    condition     = local.stop_runner_env_vars.ENABLE_STOP_RUNNER_ON_SPOT_INTERRUPTION == "true"
    error_message = "The Lambda must be told to stop the runner."
  }

  assert {
    condition = (
      jsondecode(local.stop_runner_policy_json).Statement[0].Action == ["ssm:SendCommand"]
      && toset(jsondecode(local.stop_runner_policy_json).Statement[0].Resource) == toset([
        "arn:aws:ssm:*::document/AWS-RunShellScript",
        "arn:aws:ssm:*::document/AWS-RunPowerShellScript",
      ])
    )
    error_message = "SendCommand on documents must be limited to the two AWS run script documents."
  }

  assert {
    condition = (
      jsondecode(local.stop_runner_policy_json).Statement[1].Resource == ["arn:aws:ec2:*:*:instance/*"]
      && jsondecode(local.stop_runner_policy_json).Statement[1].Condition.StringLike == { "ssm:resourceTag/ghr:environment" = "test*" }
    )
    error_message = "SendCommand on instances must be constrained by the runner tag."
  }
}
