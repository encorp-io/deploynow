---
description: Deploy this app with DeployNow and follow the deployment until it finishes
argument-hint: "[project/environment/app or app id]"
---

Deploy with the DeployNow MCP tools. Find the app with list_projects (match $ARGUMENTS, or this repository's name or image), confirm the app and environment with the user if more than one fits, If no app fits, offer to set it up first (step 10 of the deploynow-ready skill: create_app with dry_run, request_env_secrets for secrets, add_domain). Call get_app_readiness, then deploy_app; if it returns confirmationRequired, give the user the link and wait with get_confirmation. Then follow get_deployment until it succeeds or fails. On failure, read the deployment log and container_logs, explain the cause and suggest a fix. If the deploynow MCP server isn't connected, say how to connect it (see the plugin README) and stop.

$ARGUMENTS
