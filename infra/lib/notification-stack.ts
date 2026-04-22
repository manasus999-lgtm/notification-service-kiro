import * as cdk from "aws-cdk-lib";
import { Construct } from "constructs";
import * as sqs from "aws-cdk-lib/aws-sqs";
import * as lambda from "aws-cdk-lib/aws-lambda";
import { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import * as apigateway from "aws-cdk-lib/aws-apigateway";
import { SqsEventSource } from "aws-cdk-lib/aws-lambda-event-sources";
import * as path from "path";

export class NotificationStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // Dead Letter Queue — retains messages for 14 days
    const dlq = new sqs.Queue(this, "NotificationDLQ", {
      retentionPeriod: cdk.Duration.days(14),
    });

    // Main Queue — moves messages to DLQ after 3 failed receive attempts
    const mainQueue = new sqs.Queue(this, "NotificationMainQueue", {
      deadLetterQueue: {
        queue: dlq,
        maxReceiveCount: 3,
      },
    });

    // API Handler Lambda — validates requests and enqueues to Main Queue
    const apiHandler = new NodejsFunction(this, "ApiHandlerLambda", {
      runtime: lambda.Runtime.NODEJS_22_X,
      entry: path.join(__dirname, "../../api/handler.ts"),
      handler: "handler",
      environment: {
        QUEUE_URL: mainQueue.queueUrl,
      },
    });

    // Grant the API Handler permission to send messages to the Main Queue
    mainQueue.grantSendMessages(apiHandler);

    // Worker Lambda — consumes messages from Main Queue and simulates delivery
    const worker = new NodejsFunction(this, "WorkerLambda", {
      runtime: lambda.Runtime.NODEJS_22_X,
      entry: path.join(__dirname, "../../worker/handler.ts"),
      handler: "handler",
    });

    // Wire Main Queue as the event source for the Worker Lambda
    worker.addEventSource(new SqsEventSource(mainQueue));

    // REST API — exposes POST /notify backed by the API Handler Lambda
    const api = new apigateway.RestApi(this, "NotificationApi");
    const notifyResource = api.root.addResource("notify");
    notifyResource.addMethod("POST", new apigateway.LambdaIntegration(apiHandler));
  }
}
