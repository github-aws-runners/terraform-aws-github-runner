output "scale_up" {
  description = "Scale-up Lambda resources."
  value = {
    lambda    = aws_lambda_function.scale_up
    log_group = aws_cloudwatch_log_group.scale_up
    # Export explicit attributes, not the whole resource, to avoid deprecated-source warnings (#5159).
    role = {
      arn                   = aws_iam_role.scale_up.arn
      assume_role_policy    = aws_iam_role.scale_up.assume_role_policy
      create_date           = aws_iam_role.scale_up.create_date
      description           = aws_iam_role.scale_up.description
      force_detach_policies = aws_iam_role.scale_up.force_detach_policies
      id                    = aws_iam_role.scale_up.id
      max_session_duration  = aws_iam_role.scale_up.max_session_duration
      name                  = aws_iam_role.scale_up.name
      name_prefix           = aws_iam_role.scale_up.name_prefix
      path                  = aws_iam_role.scale_up.path
      permissions_boundary  = aws_iam_role.scale_up.permissions_boundary
      tags                  = aws_iam_role.scale_up.tags
      tags_all              = aws_iam_role.scale_up.tags_all
      unique_id             = aws_iam_role.scale_up.unique_id
    }
  }
}

output "scale_down" {
  description = "Scale-down Lambda resources."
  value = {
    lambda    = aws_lambda_function.scale_down
    log_group = aws_cloudwatch_log_group.scale_down
    # Export explicit attributes, not the whole resource, to avoid deprecated-source warnings (#5159).
    role = {
      arn                   = aws_iam_role.scale_down.arn
      assume_role_policy    = aws_iam_role.scale_down.assume_role_policy
      create_date           = aws_iam_role.scale_down.create_date
      description           = aws_iam_role.scale_down.description
      force_detach_policies = aws_iam_role.scale_down.force_detach_policies
      id                    = aws_iam_role.scale_down.id
      max_session_duration  = aws_iam_role.scale_down.max_session_duration
      name                  = aws_iam_role.scale_down.name
      name_prefix           = aws_iam_role.scale_down.name_prefix
      path                  = aws_iam_role.scale_down.path
      permissions_boundary  = aws_iam_role.scale_down.permissions_boundary
      tags                  = aws_iam_role.scale_down.tags
      tags_all              = aws_iam_role.scale_down.tags_all
      unique_id             = aws_iam_role.scale_down.unique_id
    }
  }
}
