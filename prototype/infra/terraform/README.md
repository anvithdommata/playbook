# AWS design only

**Never launched.** No AWS credentials, account, real plan or deployment were used. The default guard fails closed. Keep it disabled. The two mock tests cover the refusal and an offline full plan. Mock tests cannot verify regional availability, quotas, IAM permissions, versions or connectivity.

Run from this directory in PowerShell. Only initialization needs the provider registry. No AWS profiles, home directories or environment variables are mounted.

```powershell
docker run --rm -v "${PWD}:/src" -w /src hashicorp/terraform:1.12.2 init -backend=false
foreach ($check in 'fmt -check','validate','test') {
    $arguments = $check.Split(' ')
    docker run --rm --network none -v "${PWD}:/src" -w /src hashicorp/terraform:1.12.2 @arguments
    if ($LASTEXITCODE) { throw $check }
}
docker run --rm --network none -v "${PWD}:/src" -w /src ghcr.io/terraform-linters/tflint:v0.58.1
```

## Rough monthly budget

USD in Ohio at 730 hours, on demand, two nodes. Illustrative estimates only. Reprice with the [AWS calculator](https://calculator.aws/) before any decision.

| Component | USD/month |
|---|---:|
| [EKS standard support](https://aws.amazon.com/eks/pricing/) | 73 |
| Two [t3.large nodes](https://aws.amazon.com/ec2/pricing/on-demand/) and disks | 127 |
| Two [NAT gateways and four public addresses](https://aws.amazon.com/vpc/pricing/) | 80 |
| [ALB](https://aws.amazon.com/elasticloadbalancing/pricing/) base | 17 |
| [RDS PostgreSQL](https://aws.amazon.com/rds/postgresql/pricing/) Multi-AZ medium and storage | 110–140 |
| Two [Redis small nodes](https://aws.amazon.com/elasticache/pricing/) | 45–65 |
| Estimated baseline | 452–502 |

Data transfer, NAT processing, ALB capacity, logs, snapshots, image storage, secrets, extra nodes and extended support cost extra.

## Future integration requirements

- Use restricted encrypted remote state with versioning and locking. The Redis password appears in state. RDS manages its own admin secret. Keep the Redis secret and state private.
- Supply a regional ACM certificate and DNS. Arrange private access to the EKS API, install metrics-server and the AWS Load Balancer Controller with dedicated IAM permissions, enable VPC CNI policy enforcement, then bind the target group ARN to the proxy Service port 8080 via TargetGroupBinding. The ALB has no registered pods until that binding exists.
- Publish an immutable image to ECR and replace the AWS overlay's image and origin placeholders. Create a least-privileged database user, provision the RDS CA and inject the connections Secret described in ../k8s/aws/README.md. Run migrations before the Deployments. Verify Redis 7.1 compatibility, HTTPS and client IP forwarding before allowing public traffic.

## Future teardown only

1. Stop traffic, back up data, remove the binding and workloads, then remove controller-created load balancers and volumes. Empty the ECR repository after preserving required images.
2. A future authorized operator must use the original secured state, certificate variable and paid opt-in to review a destroy plan and run `terraform destroy`. Check for an existing snapshot named playbook-final first.
3. Verify EKS, nodes, NAT gateways, public IPs, ALB, databases and disks are gone. Review retained snapshots, logs, pending secret deletions and state storage separately. Keep state until reconciliation is complete.
