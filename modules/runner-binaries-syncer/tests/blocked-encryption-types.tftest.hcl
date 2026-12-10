mock_provider "aws" {
  mock_data "aws_iam_policy_document" {
    defaults = {
      json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}"
    }
  }

  mock_data "aws_caller_identity" {
    defaults = {
      account_id = "123456789012"
    }
  }
}

variables {
  distribution_bucket_name = "runner-dist-test"
  lambda_s3_bucket         = "lambda-artifacts"
  syncer_lambda_s3_key     = "runner-binaries-syncer.zip"
}

run "forwards_blocked_encryption_types" {
  command = plan

  variables {
    server_side_encryption_configuration = {
      rule = {
        blocked_encryption_types = ["SSE-C"]
        apply_server_side_encryption_by_default = {
          sse_algorithm = "AES256"
        }
      }
    }
  }

  assert {
    condition = toset(one(aws_s3_bucket_server_side_encryption_configuration.action_dist[0].rule).blocked_encryption_types) == toset([
      "SSE-C"
    ])
    error_message = "The rule must forward blocked_encryption_types so plans stop drifting once S3 blocks SSE-C by default."
  }
}

run "keeps_existing_arguments_in_place" {
  command = plan

  variables {
    server_side_encryption_configuration = {
      rule = {
        bucket_key_enabled       = true
        blocked_encryption_types = ["SSE-C"]
        apply_server_side_encryption_by_default = {
          sse_algorithm     = "aws:kms"
          kms_master_key_id = "arn:aws:kms:eu-west-1:123456789012:key/11111111-1111-1111-1111-111111111111"
        }
      }
    }
  }

  assert {
    condition     = one(aws_s3_bucket_server_side_encryption_configuration.action_dist[0].rule).apply_server_side_encryption_by_default[0].sse_algorithm == "aws:kms"
    error_message = "The existing encryption-by-default settings must keep flowing through alongside the new attribute."
  }

  assert {
    condition     = one(aws_s3_bucket_server_side_encryption_configuration.action_dist[0].rule).bucket_key_enabled == true
    error_message = "bucket_key_enabled must keep flowing through unchanged."
  }

  assert {
    condition     = one(aws_s3_bucket_server_side_encryption_configuration.action_dist[0].rule).apply_server_side_encryption_by_default[0].kms_master_key_id == "arn:aws:kms:eu-west-1:123456789012:key/11111111-1111-1111-1111-111111111111"
    error_message = "The KMS key must keep flowing through unchanged."
  }

  assert {
    condition = toset(one(aws_s3_bucket_server_side_encryption_configuration.action_dist[0].rule).blocked_encryption_types) == toset([
      "SSE-C"
    ])
    error_message = "blocked_encryption_types must be forwarded together with the existing rule arguments."
  }
}
