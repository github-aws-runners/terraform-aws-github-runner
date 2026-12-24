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

  mock_resource "aws_s3_bucket" {
    defaults = {
      arn    = "arn:aws:s3:::test-bucket"
      id     = "test-bucket"
      bucket = "test-bucket"
      region = "eu-west-1"
    }
  }

  mock_resource "aws_iam_role" {
    defaults = {
      arn  = "arn:aws:iam::123456789012:role/test-syncer"
      id   = "test-syncer"
      name = "test-syncer"
    }
  }

  mock_resource "aws_lambda_function" {
    defaults = {
      arn = "arn:aws:lambda:eu-west-1:123456789012:function:test-syncer"
    }
  }

  mock_resource "aws_cloudwatch_log_group" {
    defaults = {
      arn = "arn:aws:logs:eu-west-1:123456789012:log-group:/aws/lambda/test-syncer"
    }
  }

  mock_resource "aws_cloudwatch_event_rule" {
    defaults = {
      arn = "arn:aws:events:eu-west-1:123456789012:rule/test-syncer"
    }
  }
}

variables {
  distribution_bucket_name = "test-bucket"
  lambda_s3_bucket         = "lambda-artifacts"
  syncer_lambda_s3_key     = "syncer.zip"
}

run "exposes_explicit_role_and_bucket_attributes" {
  command = apply

  assert {
    condition = (
      output.bucket.id == aws_s3_bucket.action_dist.id
      && output.bucket.arn == aws_s3_bucket.action_dist.arn
      && output.bucket.bucket == aws_s3_bucket.action_dist.bucket
    )
    error_message = "The bucket output must project the S3 bucket identity attributes."
  }

  assert {
    condition = (
      output.lambda_role.id == aws_iam_role.syncer_lambda.id
      && output.lambda_role.arn == aws_iam_role.syncer_lambda.arn
      && output.lambda_role.name == aws_iam_role.syncer_lambda.name
    )
    error_message = "The lambda_role output must project the IAM role identity attributes."
  }

  assert {
    condition = (
      !contains(keys(output.bucket), "policy")
      && !contains(keys(output.lambda_role), "managed_policy_arns")
    )
    error_message = "Deprecated bucket and role attributes must not be exported."
  }
}
