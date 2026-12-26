resource "aws_lb" "main" {
  name                       = "playbook"
  load_balancer_type         = "application"
  subnets                    = local.public
  security_groups            = [aws_security_group.main["alb"].id]
  drop_invalid_header_fields = true
  idle_timeout               = 3600
}

resource "aws_lb_target_group" "proxy" {
  name        = "playbook"
  port        = 8080
  protocol    = "HTTP"
  target_type = "ip"
  vpc_id      = aws_vpc.main.id
  health_check {
    path = "/api/ready"
  }
}

resource "aws_lb_listener" "https" {
  load_balancer_arn = aws_lb.main.arn
  port              = 443
  protocol          = "HTTPS"
  certificate_arn   = var.certificate_arn
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.proxy.arn
  }
}

resource "aws_iam_role" "main" {
  depends_on = [terraform_data.guard]
  for_each   = { cluster = "eks", nodes = "ec2" }
  name       = "playbook-${each.key}"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "${each.value}.amazonaws.com" }
    }]
  })
}

resource "aws_iam_role_policy_attachment" "main" {
  for_each = {
    AmazonEKSClusterPolicy             = "cluster"
    AmazonEKSWorkerNodePolicy          = "nodes"
    AmazonEKS_CNI_Policy               = "nodes"
    AmazonEC2ContainerRegistryPullOnly = "nodes"
  }
  role       = aws_iam_role.main[each.value].name
  policy_arn = "arn:aws:iam::aws:policy/${each.key}"
}

resource "aws_eks_cluster" "main" {
  depends_on = [aws_iam_role_policy_attachment.main]
  name       = "playbook"
  role_arn   = aws_iam_role.main["cluster"].arn
  vpc_config {
    subnet_ids              = local.private
    endpoint_private_access = true
    endpoint_public_access  = false
  }
  enabled_cluster_log_types = ["api", "audit", "authenticator"]
}

resource "aws_launch_template" "nodes" {
  depends_on  = [terraform_data.guard]
  name_prefix = "playbook-"
  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }
  block_device_mappings {
    device_name = "/dev/xvda"
    ebs {
      encrypted             = true
      volume_size           = 30
      volume_type           = "gp3"
      delete_on_termination = true
    }
  }
}

resource "aws_eks_node_group" "main" {
  depends_on      = [aws_route_table_association.private]
  cluster_name    = aws_eks_cluster.main.name
  node_group_name = "playbook"
  node_role_arn   = aws_iam_role.main["nodes"].arn
  subnet_ids      = local.private
  instance_types  = ["t3.large"]
  scaling_config {
    desired_size = 2
    min_size     = 2
    max_size     = 4
  }
  launch_template {
    id      = aws_launch_template.nodes.id
    version = aws_launch_template.nodes.latest_version
  }
}

resource "aws_ecr_repository" "app" {
  depends_on           = [terraform_data.guard]
  name                 = "playbook"
  image_tag_mutability = "IMMUTABLE"
  encryption_configuration {
    encryption_type = "AES256"
  }
  image_scanning_configuration {
    scan_on_push = true
  }
}
