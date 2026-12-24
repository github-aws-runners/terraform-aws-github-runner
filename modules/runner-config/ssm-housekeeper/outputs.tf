output "housekeeper" {
  description = "SSM housekeeper Lambda resources."
  value = {
    lambda    = aws_lambda_function.ssm_housekeeper
    log_group = aws_cloudwatch_log_group.ssm_housekeeper
    # Export explicit attributes, not the whole resource, to avoid deprecated-source warnings (#5159).
    role = {
      arn                   = aws_iam_role.ssm_housekeeper.arn
      assume_role_policy    = aws_iam_role.ssm_housekeeper.assume_role_policy
      create_date           = aws_iam_role.ssm_housekeeper.create_date
      description           = aws_iam_role.ssm_housekeeper.description
      force_detach_policies = aws_iam_role.ssm_housekeeper.force_detach_policies
      id                    = aws_iam_role.ssm_housekeeper.id
      max_session_duration  = aws_iam_role.ssm_housekeeper.max_session_duration
      name                  = aws_iam_role.ssm_housekeeper.name
      name_prefix           = aws_iam_role.ssm_housekeeper.name_prefix
      path                  = aws_iam_role.ssm_housekeeper.path
      permissions_boundary  = aws_iam_role.ssm_housekeeper.permissions_boundary
      tags                  = aws_iam_role.ssm_housekeeper.tags
      tags_all              = aws_iam_role.ssm_housekeeper.tags_all
      unique_id             = aws_iam_role.ssm_housekeeper.unique_id
    }
  }
}
