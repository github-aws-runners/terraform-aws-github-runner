output "lambda" {
  description = "Job-retry Lambda resources."
  value = {
    function  = aws_lambda_function.job_retry
    log_group = aws_cloudwatch_log_group.job_retry
    # Export explicit attributes, not the whole resource, to avoid deprecated-source warnings (#5159).
    role = {
      arn                   = aws_iam_role.job_retry.arn
      assume_role_policy    = aws_iam_role.job_retry.assume_role_policy
      create_date           = aws_iam_role.job_retry.create_date
      description           = aws_iam_role.job_retry.description
      force_detach_policies = aws_iam_role.job_retry.force_detach_policies
      id                    = aws_iam_role.job_retry.id
      max_session_duration  = aws_iam_role.job_retry.max_session_duration
      name                  = aws_iam_role.job_retry.name
      name_prefix           = aws_iam_role.job_retry.name_prefix
      path                  = aws_iam_role.job_retry.path
      permissions_boundary  = aws_iam_role.job_retry.permissions_boundary
      tags                  = aws_iam_role.job_retry.tags
      tags_all              = aws_iam_role.job_retry.tags_all
      unique_id             = aws_iam_role.job_retry.unique_id
    }
  }
}

output "job_retry_check_queue" {
  description = "Queue consumed by the job-retry Lambda."
  value       = aws_sqs_queue.job_retry_check_queue
}
