terraform {
  required_version = "~> 1.12.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "= 6.0.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "= 3.7.2"
    }
  }
  # backend "s3" {
  #   bucket = "replace-with-private-versioned-bucket"
  #   key = "playbook/terraform.tfstate"
  #   region = "us-east-2"
  #   encrypt = true
  #   use_lockfile = true
  # }
}

provider "aws" {
  region = "us-east-2"
  default_tags {
    tags = { Project = "playbook" }
  }
}

variable "allow_paid_resources" {
  type        = bool
  default     = false
  description = "Explicit opt-in to billable infrastructure"
}

variable "certificate_arn" {
  type        = string
  description = "Regional ACM certificate for the public listener"
}

resource "terraform_data" "guard" {
  lifecycle {
    precondition {
      condition     = var.allow_paid_resources
      error_message = "Paid infrastructure is disabled."
    }
  }
}
