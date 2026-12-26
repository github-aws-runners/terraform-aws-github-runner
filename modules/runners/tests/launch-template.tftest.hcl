mock_provider "aws" {
  mock_data "aws_iam_policy_document" {
    defaults = {
      json = "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Principal\":{\"Service\":\"lambda.amazonaws.com\"},\"Action\":\"sts:AssumeRole\"}]}"
    }
  }

  mock_resource "aws_iam_role" {
    defaults = {
      arn = "arn:aws:iam::123456789012:role/test-role"
    }
  }

  mock_resource "aws_lambda_function" {
    defaults = {
      arn = "arn:aws:lambda:eu-west-1:123456789012:function:test"
    }
  }

  mock_resource "aws_cloudwatch_event_rule" {
    defaults = {
      arn = "arn:aws:events:eu-west-1:123456789012:rule/test"
    }
  }
}

variables {
  aws_region = "eu-west-1"
  vpc_id     = "vpc-12345678"
  subnet_ids = ["subnet-12345678"]

  instance_types = ["m5.large"]

  s3_runner_binaries = {
    arn = "arn:aws:s3:::my-bucket"
    id  = "my-bucket"
    key = "runners/linux/actions-runner.tar.gz"
  }

  sqs_build_queue = {
    arn = "arn:aws:sqs:eu-west-1:123456789012:build-queue"
    url = "https://sqs.eu-west-1.amazonaws.com/123456789012/build-queue"
  }

  enable_organization_runners = true
  enable_ssm_on_runners       = true
  runner_labels               = ["self-hosted", "linux", "x64"]

  lambda_s3_bucket      = "my-lambda-bucket"
  runners_lambda_s3_key = "runners.zip"

  github_app_parameters = {
    key_base64 = { name = "/github-runner/key-base64", arn = "arn:aws:ssm:eu-west-1:123456789012:parameter/github-runner/key-base64" }
    id         = { name = "/github-runner/app-id", arn = "arn:aws:ssm:eu-west-1:123456789012:parameter/github-runner/app-id" }
  }

  ssm_paths = {
    root   = "/github-runner"
    tokens = "tokens"
    config = "config"
  }
}

run "omits_on_demand_override_launch_template_by_default" {
  command = plan

  assert {
    condition     = toset(keys(aws_launch_template.runner)) == toset(["default"])
    error_message = "Only a single launch template must exist when instance_capacity_type_override_enabled is not set."
  }

  assert {
    condition     = length(aws_launch_template.runner["default"].enclave_options) == 0
    error_message = "The launch template must omit enclave options by default."
  }

  assert {
    condition     = aws_lambda_function.scale_up.environment[0].variables["ON_DEMAND_OVERRIDE_LAUNCH_TEMPLATE_NAME"] == ""
    error_message = "The scale-up Lambda must not get an on-demand-override launch template name when the feature is disabled."
  }
}

run "creates_on_demand_override_launch_template_when_capacity_type_override_enabled" {
  command = plan

  variables {
    instance_target_capacity_type           = "spot"
    instance_capacity_type_override_enabled = true
  }

  assert {
    condition     = toset(keys(aws_launch_template.runner)) == toset(["default", "on_demand_override"])
    error_message = "Enabling instance_capacity_type_override_enabled must create both launch template variants."
  }

  assert {
    condition = toset([
      for tag_specification in aws_launch_template.runner["default"].tag_specifications : tag_specification.resource_type
    ]) == toset(["instance", "volume", "network-interface", "spot-instances-request"])
    error_message = "The default variant must keep tagging the spot-instances-request resource when the default capacity type is spot."
  }

  assert {
    condition = toset([
      for tag_specification in aws_launch_template.runner["on_demand_override"].tag_specifications : tag_specification.resource_type
    ]) == toset(["instance", "volume", "network-interface"])
    error_message = "The on-demand-override variant must never tag the spot-instances-request resource."
  }

  assert {
    condition     = aws_lambda_function.scale_up.environment[0].variables["ON_DEMAND_OVERRIDE_LAUNCH_TEMPLATE_NAME"] == aws_launch_template.runner["on_demand_override"].name
    error_message = "The scale-up Lambda must get the on-demand-override launch template name when the feature is enabled."
  }
}

run "enables_nitro_enclaves_on_each_launch_template" {
  command = plan

  variables {
    instance_types                          = ["c7g.4xlarge"]
    runner_architecture                     = "arm64"
    instance_capacity_type_override_enabled = true
    enable_runner_nitro_enclaves            = true
  }

  assert {
    condition = alltrue([
      for template in values(aws_launch_template.runner) : one(template.enclave_options).enabled
    ])
    error_message = "Every launch template variant must enable Nitro Enclaves when opted in."
  }
}

run "rejects_nitro_enclaves_with_nested_virtualization" {
  command = plan

  variables {
    instance_types               = ["m8i.4xlarge"]
    enable_runner_nitro_enclaves = true
    cpu_options                  = { nested_virtualization = "enabled" }
  }

  expect_failures = [aws_launch_template.runner]
}

run "creates_on_demand_override_launch_template_even_when_failover_is_configured" {
  command = plan

  variables {
    instance_capacity_type_override_enabled = true
    enable_on_demand_failover_for_errors    = ["InsufficientInstanceCapacity"]
  }

  # The override variant's creation is driven solely by instance_capacity_type_override_enabled
  # (a plan-known flag), not by instance_target_capacity_type or on_demand_failover_for_errors,
  # so that those values are free to remain unknown until apply without breaking the resource's
  # for_each. Both variants exist here even though neither ever tags spot-instances-request.
  assert {
    condition     = toset(keys(aws_launch_template.runner)) == toset(["default", "on_demand_override"])
    error_message = "The override variant must be created whenever instance_capacity_type_override_enabled is set, regardless of on_demand_failover_for_errors."
  }

  assert {
    condition = alltrue([
      for key in keys(aws_launch_template.runner) : !contains([
        for tag_specification in aws_launch_template.runner[key].tag_specifications : tag_specification.resource_type
      ], "spot-instances-request")
    ])
    error_message = "Neither variant should tag spot-instances-request when on_demand_failover_for_errors is configured."
  }
}

run "omits_instance_type_without_credit_specification" {
  command = plan

  assert {
    condition     = aws_launch_template.runner["default"].instance_type == null
    error_message = "The launch template must not set an instance type when credit_specification is unset."
  }
}

run "sets_instance_type_with_credit_specification" {
  command = plan

  variables {
    instance_types                          = ["t3.large", "t3a.large"]
    credit_specification                    = "standard"
    instance_capacity_type_override_enabled = true
  }

  assert {
    condition = alltrue([
      for template in values(aws_launch_template.runner) :
      template.instance_type == "t3.large" && one(template.credit_specification).cpu_credits == "standard"
    ])
    error_message = "Every launch template variant must set the first instance type, otherwise the AWS provider drops credit_specification."
  }
}

run "network_interfaces_move_security_groups_to_the_interfaces" {
  command = plan

  variables {
    enable_managed_runner_security_group = false
    runner_additional_security_group_ids = ["sg-shared"]
    network_interfaces = [
      { device_index = 0 },
      { device_index = 1, security_groups = ["sg-own"] },
      { device_index = 2, network_interface_id = "eni-12345678" },
    ]
  }

  assert {
    condition     = length(aws_launch_template.runner["default"].vpc_security_group_ids) == 0
    error_message = "Instance-level security groups must not be set together with network interfaces."
  }

  assert {
    condition = (
      toset(aws_launch_template.runner["default"].network_interfaces[0].security_groups) == toset(["sg-shared"])
      && toset(aws_launch_template.runner["default"].network_interfaces[1].security_groups) == toset(["sg-own"])
      && length(coalesce(aws_launch_template.runner["default"].network_interfaces[2].security_groups, [])) == 0
    )
    error_message = "Interfaces without security groups must get the runner security groups, except interfaces that attach an existing ENI."
  }
}

run "no_network_interfaces_keeps_instance_security_groups" {
  command = plan

  variables {
    enable_managed_runner_security_group = false
    runner_additional_security_group_ids = ["sg-shared"]
  }

  assert {
    condition = (
      toset(aws_launch_template.runner["default"].vpc_security_group_ids) == toset(["sg-shared"])
      && length(aws_launch_template.runner["default"].network_interfaces) == 0
    )
    error_message = "Without network interfaces, the security groups must stay on the instance."
  }
}

run "registration_jit_prefix" {
  command = plan
  variables {
    enable_ephemeral_runners = true
    enable_jit_config        = null
    runner_name_prefix       = "jit-"
    runner_ec2_tags = {
      "ghr:runner_name_prefix"            = "tag-"
      "ghr:registered_runner_name_prefix" = "untrusted-"
    }
  }
  assert {
    condition = alltrue([
      for template in values(aws_launch_template.runner) :
      one([for tags in template.tag_specifications : tags.tags["ghr:registered_runner_name_prefix"] if tags.resource_type == "instance"]) == "jit-"
    ])
    error_message = "Cleanup's authoritative prefix must match the registration path and cannot be overridden by user tags."
  }
}

run "registration_non_jit_prefix" {
  command = plan
  variables {
    enable_ephemeral_runners = true
    enable_jit_config        = false
    runner_name_prefix       = "jit-"
    runner_ec2_tags = {
      "ghr:runner_name_prefix"            = "tag-"
      "ghr:registered_runner_name_prefix" = "untrusted-"
    }
  }
  assert {
    condition = alltrue([
      for template in values(aws_launch_template.runner) :
      one([for tags in template.tag_specifications : tags.tags["ghr:registered_runner_name_prefix"] if tags.resource_type == "instance"]) == "tag-"
    ])
    error_message = "Cleanup's authoritative prefix must match the registration path and cannot be overridden by user tags."
  }
}

run "registration_persistent_prefix" {
  command = plan
  variables {
    enable_ephemeral_runners = false
    enable_jit_config        = true
    runner_name_prefix       = "jit-"
    runner_ec2_tags = {
      "ghr:runner_name_prefix"            = "tag-"
      "ghr:registered_runner_name_prefix" = "untrusted-"
    }
  }
  assert {
    condition = alltrue([
      for template in values(aws_launch_template.runner) :
      one([for tags in template.tag_specifications : tags.tags["ghr:registered_runner_name_prefix"] if tags.resource_type == "instance"]) == "tag-"
    ])
    error_message = "Cleanup's authoritative prefix must match the registration path and cannot be overridden by user tags."
  }
}
