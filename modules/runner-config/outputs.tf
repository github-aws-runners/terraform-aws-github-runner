output "runner" {
  description = "Common runner resources. The role is null when an external runner role is used."
  value = {
    # Export explicit attributes, not the whole resource, to avoid deprecated-source warnings (#5159).
    role = one([for role in aws_iam_role.runner : {
      arn                   = role.arn
      assume_role_policy    = role.assume_role_policy
      create_date           = role.create_date
      description           = role.description
      force_detach_policies = role.force_detach_policies
      id                    = role.id
      max_session_duration  = role.max_session_duration
      name                  = role.name
      name_prefix           = role.name_prefix
      path                  = role.path
      permissions_boundary  = role.permissions_boundary
      tags                  = role.tags
      tags_all              = role.tags_all
      unique_id             = role.unique_id
    }])
  }
}

output "scale_up" {
  description = "Scale-up control-plane resources. Null when webhook orchestration is not configured."
  value       = one(module.orchestration_webhook[*].scale_up)
}

output "scale_down" {
  description = "Scale-down control-plane resources. Null when webhook orchestration is not configured."
  value       = one(module.orchestration_webhook[*].scale_down)
}

output "pool" {
  description = "Scheduled pool resources. Null when no pool configuration is supplied."
  value       = one(module.orchestration_webhook[*].pool)
}

output "orchestration_provider" {
  description = "Resources grouped under the selected runner orchestration provider."
  value = merge(
    {
      webhook = local.orchestration_provider_enabled.webhook ? {
        scale_up   = one(module.orchestration_webhook[*].scale_up)
        scale_down = one(module.orchestration_webhook[*].scale_down)
        pool       = one(module.orchestration_webhook[*].pool)
        job_retry  = one(module.orchestration_webhook[*].job_retry)
      } : null
    },
    local.orchestration_provider_enabled.scale_set ? {
      scale_set = {}
    } : {},
  )
}

output "compute_provider_contract" {
  description = "Provider-neutral compute-provider capabilities consumed by topology-level orchestration."
  value = {
    type         = local.provider_contract.type
    capabilities = local.provider_contract.capabilities
  }
}

output "provider" {
  description = "Provider-specific resources grouped under the selected provider namespace and type."
  value = {
    aws = {
      ec2 = local.provider_key == "aws_ec2" ? local.provider_contract.resources : null
    }
  }
}
