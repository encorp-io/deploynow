---
description: Deploy this app with DeployNow and follow the deployment until it finishes
argument-hint: "[project/environment/app or app id]"
---

Deploy with the DeployNow MCP tools. Find the app with list_projects (match $ARGUMENTS, or this repository's name or image), confirm the app and environment with the user if more than one fits, call deploy_app, then follow get_deployment until it succeeds or fails. On failure, read the deployment log and container_logs, explain the cause and suggest a fix. If the deploynow MCP server isn't connected, say how to connect it (see the plugin README) and stop.

$ARGUMENTS
