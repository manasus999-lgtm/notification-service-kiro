#!/usr/bin/env node
import * as cdk from "aws-cdk-lib";
import { NotificationStack } from "../lib/notification-stack";

const app = new cdk.App();
new NotificationStack(app, "NotificationStack");
