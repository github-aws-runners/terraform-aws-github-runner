output "launch_template" {
  value = aws_launch_template.runner["default"]
}

output "launch_template_name_on_demand_override" {
  value = local.on_demand_override_launch_template_created ? aws_launch_template.runner["on_demand_override"].name : null
}

# Role outputs expose selected attributes instead of the whole resource to
# avoid "Value derived from a deprecated source" warnings (managed_policy_arns).
output "role_runner" {
  value = [for role in aws_iam_role.runner : {
    id   = role.id
    arn  = role.arn
    name = role.name
  }]
}

output "lambda_scale_up" {
  value = aws_lambda_function.scale_up
}

output "lambda_scale_up_log_group" {
  value = aws_cloudwatch_log_group.scale_up
}

output "role_scale_up" {
  value = {
    id   = aws_iam_role.scale_up.id
    arn  = aws_iam_role.scale_up.arn
    name = aws_iam_role.scale_up.name
  }
}

output "lambda_scale_down" {
  value = aws_lambda_function.scale_down
}

output "lambda_scale_down_log_group" {
  value = aws_cloudwatch_log_group.scale_down
}

output "role_scale_down" {
  value = {
    id   = aws_iam_role.scale_down.id
    arn  = aws_iam_role.scale_down.arn
    name = aws_iam_role.scale_down.name
  }
}

output "lambda_pool" {
  value = try(module.pool[0].lambda, null)
}

output "lambda_pool_log_group" {
  value = try(module.pool[0].lambda_log_group, null)
}

output "role_pool" {
  value = try(module.pool[0].role_pool, null)
}

output "runners_log_groups" {
  description = "List of log groups from different log files of runner machine."
  value       = try(aws_cloudwatch_log_group.gh_runners, [])
}

output "logfiles" {
  value       = local.logfiles
  description = "List of logfiles to send to CloudWatch. Object description: `log_group_name`: Name of the log group, `file_path`: path to the log file, `log_stream_name`: name of the log stream."
}
