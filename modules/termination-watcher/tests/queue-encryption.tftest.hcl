mock_provider "aws" {
  mock_data "aws_iam_policy_document" { defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" } }
  mock_resource "aws_iam_role" { defaults = { arn = "arn:aws:iam::123456789012:role/test" } }
  mock_resource "aws_lambda_function" { defaults = { arn = "arn:aws:lambda:eu-west-1:123456789012:function:test" } }
  mock_resource "aws_cloudwatch_event_rule" { defaults = { arn = "arn:aws:events:eu-west-1:123456789012:rule/test" } }
  mock_resource "aws_sqs_queue" { defaults = { arn = "arn:aws:sqs:eu-west-1:123456789012:test", url = "https://sqs.eu-west-1.amazonaws.com/123456789012/test" } }
}

run "customer_key_is_used_by_both_queues" {
  command = apply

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
      enable_runner_deregistration = true
      github_app_parameters = {
        id         = { name = "/app/id", arn = "arn:aws:ssm:eu-west-1:123456789012:parameter/app/id" }
        key_base64 = { name = "/app/key", arn = "arn:aws:ssm:eu-west-1:123456789012:parameter/app/key" }
      }
      queue_encryption = {
        kms_data_key_reuse_period_seconds = 600
        kms_master_key_id                 = "arn:aws:kms:eu-west-1:123456789012:key/33333333-3333-3333-3333-333333333333"
        sqs_managed_sse_enabled           = null
      }
    }
  }

  assert {
    condition = alltrue([for queue in [aws_sqs_queue.deregister_retry[0], aws_sqs_queue.deregister_retry_dlq[0]] :
      queue.kms_master_key_id == "arn:aws:kms:eu-west-1:123456789012:key/33333333-3333-3333-3333-333333333333"
      && queue.kms_data_key_reuse_period_seconds == 600
    ])
    error_message = "Both queues must be encrypted with the configured key."
  }

  assert {
    condition = alltrue([for policy in [
      aws_iam_role_policy.deregister_retry_sqs[0].policy,
      aws_iam_role_policy.notification_sqs_send[0].policy,
      aws_iam_role_policy.termination_sqs_send[0].policy,
      ] :
      jsondecode(policy).Statement[1].Resource == ["arn:aws:kms:eu-west-1:123456789012:key/33333333-3333-3333-3333-333333333333"]
      && toset(jsondecode(policy).Statement[1].Action) == toset(["kms:Decrypt", "kms:GenerateDataKey"])
    ])
    error_message = "Every role that uses the queue must have access to the configured key."
  }
}

run "key_alias_grants_access_on_the_app_key" {
  command = apply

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
      enable_runner_deregistration = true
      github_app_parameters = {
        id         = { name = "/app/id", arn = "arn:aws:ssm:eu-west-1:123456789012:parameter/app/id" }
        key_base64 = { name = "/app/key", arn = "arn:aws:ssm:eu-west-1:123456789012:parameter/app/key" }
      }
      github_app_kms_key_arn = "arn:aws:kms:eu-west-1:123456789012:key/11111111-1111-1111-1111-111111111111"
      queue_encryption       = { kms_master_key_id = "alias/runners" }
    }
  }

  assert {
    condition     = aws_sqs_queue.deregister_retry[0].kms_master_key_id == "alias/runners"
    error_message = "The alias must be passed to the queue."
  }

  assert {
    condition = alltrue([for policy in [
      aws_iam_role_policy.deregister_retry_sqs[0].policy,
      aws_iam_role_policy.notification_sqs_send[0].policy,
      aws_iam_role_policy.termination_sqs_send[0].policy,
      ] :
      jsondecode(policy).Statement[1].Resource == ["arn:aws:kms:eu-west-1:123456789012:key/11111111-1111-1111-1111-111111111111"]
      && toset(jsondecode(policy).Statement[1].Action) == toset(["kms:Decrypt", "kms:GenerateDataKey"])
    ])
    error_message = "An alias is not a valid policy resource, so access must be given on the App key."
  }
}

run "sqs_managed_encryption_needs_no_key_access" {
  command = apply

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
      enable_runner_deregistration = true
      github_app_parameters = {
        id         = { name = "/app/id", arn = "arn:aws:ssm:eu-west-1:123456789012:parameter/app/id" }
        key_base64 = { name = "/app/key", arn = "arn:aws:ssm:eu-west-1:123456789012:parameter/app/key" }
      }
      queue_encryption = { sqs_managed_sse_enabled = true }
    }
  }

  assert {
    condition     = aws_sqs_queue.deregister_retry[0].sqs_managed_sse_enabled && aws_sqs_queue.deregister_retry_dlq[0].sqs_managed_sse_enabled
    error_message = "Both queues must use SSE-SQS."
  }

  assert {
    condition = alltrue([for policy in [
      aws_iam_role_policy.deregister_retry_sqs[0].policy,
      aws_iam_role_policy.notification_sqs_send[0].policy,
      aws_iam_role_policy.termination_sqs_send[0].policy,
    ] : length(jsondecode(policy).Statement) == 1])
    error_message = "Without a customer key no KMS statement is expected."
  }
}
