mock_provider "aws" {}

variables {
  certificate_arn = "arn:aws:acm:us-east-2:000000000000:certificate/00000000-0000-0000-0000-000000000000"
}

run "blocked_by_default" {
  command         = plan
  expect_failures = [terraform_data.guard]
}

run "offline_stack" {
  command = plan
  variables {
    allow_paid_resources = true
  }
  assert {
    condition     = length(aws_subnet.private) == 2 && length(aws_subnet.public) == 2 && length(aws_nat_gateway.main) == 2
    error_message = "Both zones need private nodes and independent egress."
  }
  assert {
    condition     = !aws_db_instance.main.publicly_accessible && aws_db_instance.main.storage_encrypted && aws_elasticache_replication_group.main.transit_encryption_enabled && !aws_eks_cluster.main.vpc_config[0].endpoint_public_access
    error_message = "The database and control plane must stay private and encryption must be enabled."
  }
}
