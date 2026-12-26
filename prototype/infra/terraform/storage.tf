resource "aws_db_subnet_group" "main" {
  name       = "playbook"
  subnet_ids = local.private
}

resource "aws_db_instance" "main" {
  identifier                  = "playbook"
  engine                      = "postgres"
  engine_version              = "18"
  instance_class              = "db.t4g.medium"
  db_name                     = "playbook"
  username                    = "playbook_admin"
  manage_master_user_password = true
  allocated_storage           = 30
  storage_type                = "gp3"
  storage_encrypted           = true
  multi_az                    = true
  publicly_accessible         = false
  backup_retention_period     = 7
  final_snapshot_identifier   = "playbook-final"
  db_subnet_group_name        = aws_db_subnet_group.main.name
  vpc_security_group_ids      = [aws_security_group.main["postgres"].id]
}

resource "aws_elasticache_subnet_group" "main" {
  name       = "playbook"
  subnet_ids = local.private
}

resource "aws_elasticache_parameter_group" "main" {
  depends_on = [terraform_data.guard]
  name       = "playbook"
  family     = "redis7"
  parameter {
    name  = "maxmemory-policy"
    value = "noeviction"
  }
}

resource "random_password" "redis" {
  length  = 48
  special = false
}

resource "aws_secretsmanager_secret" "redis" {
  depends_on = [terraform_data.guard]
  name       = "playbook/redis"
}

resource "aws_secretsmanager_secret_version" "redis" {
  secret_id     = aws_secretsmanager_secret.redis.id
  secret_string = random_password.redis.result
}

resource "aws_elasticache_replication_group" "main" {
  replication_group_id       = "playbook"
  description                = "Playbook shared queue and cache"
  engine                     = "redis"
  engine_version             = "7.1"
  node_type                  = "cache.t4g.small"
  num_cache_clusters         = 2
  automatic_failover_enabled = true
  multi_az_enabled           = true
  at_rest_encryption_enabled = true
  transit_encryption_enabled = true
  auth_token                 = random_password.redis.result
  subnet_group_name          = aws_elasticache_subnet_group.main.name
  security_group_ids         = [aws_security_group.main["redis"].id]
  parameter_group_name       = aws_elasticache_parameter_group.main.name
}

output "endpoints" {
  value = {
    alb              = aws_lb.main.dns_name
    target_group_arn = aws_lb_target_group.proxy.arn
    cluster          = aws_eks_cluster.main.name
    repository       = aws_ecr_repository.app.repository_url
    postgres         = aws_db_instance.main.address
    postgres_secret  = aws_db_instance.main.master_user_secret[0].secret_arn
    redis            = aws_elasticache_replication_group.main.primary_endpoint_address
    redis_secret     = aws_secretsmanager_secret.redis.arn
  }
}
