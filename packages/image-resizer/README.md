# image-resizer

This is a Cloud Run service that resizes images uploaded to a Cloud Storage bucket.

## Environment Variables

- `PORT`: The port number of the server, default to `8080`
- `TARGET_FOLDER`: The folder name of the resized images, default to `images`
- `TARGET_SIZES`: The sizes of the resized images, separated by comma, default to `2000,1200,800,400`
- `SLACK_LOG_HOOK`: The Slack webhook URL for logging
- `PROJECT_ID`: The GCP project ID. Cloud Run uses the service's own runtime service account (`sa-kids-nonprod-runtime` or `sa-kids-prod-runtime`).
- `KEY_FILENAME`: Not set for deployment. GCS access uses the runtime service account. Local runs may still pass a key file when both `PROJECT_ID` and `KEY_FILENAME` are set.

## Deploy

The root Cloud Build configuration builds and deploys the image-resizer Cloud
Run service. See [deploy/README.md](deploy/README.md) for configuration, secret
provisioning, and rollout instructions.

### Eventarc

Eventarc triggers are configured by [scripts/setup-infra.sh](scripts/setup-infra.sh). See [deploy/README.md](deploy/README.md). Each environment trigger watches GCS object-create audit logs and sends them to that environment's image-resizer Cloud Run service.

Run the script from the application repo root:

```bash
bash packages/image-resizer/scripts/setup-infra.sh --apply YOUR_ACCOUNT_EMAIL
```

The script creates `sa-kids-nonprod-eventarc` and `sa-kids-prod-eventarc` when they are missing, grants Eventarc Event Receiver (`roles/eventarc.eventReceiver`) on the project, grants the Pub/Sub service agent `roles/iam.serviceAccountTokenCreator` on each of those accounts, and grants `roles/run.invoker` on the destination service. It then updates the existing trigger service account. It does not recreate triggers or change trigger names or filters. Updating a trigger service account can reset the subscription acknowledgement deadline, so the script sets the dev and staging deadlines back to 200 seconds. It sets the prod trigger subscription dead letter to `image-resizer-failed` with a maximum of 5 delivery attempts, leaves the prod acknowledgement deadline unchanged, and leaves retry policies unchanged.

The caller is the Eventarc trigger service account, not the Cloud Run runtime service account. Dev and staging use `sa-kids-nonprod-eventarc@kids-reporter.iam.gserviceaccount.com`. Prod uses `sa-kids-prod-eventarc@kids-reporter.iam.gserviceaccount.com`. Each trigger service account has Eventarc Event Receiver (`roles/eventarc.eventReceiver`) on the project and `roles/run.invoker` on its destination service.

The existing prod trigger matches Cloud Audit Logs with:

- `type`: `google.cloud.audit.log.v1.written`
- `serviceName`: `storage.googleapis.com`
- `methodName`: `storage.objects.create`
- path pattern: `resourceName=projects/_/buckets/kids-storage.twreporter.org/objects/images/*`

The source folder is set in the Eventarc filter. The target folder is set in the environment variable `TARGET_FOLDER`.

Example event payload:

```json
{
  "@type": "type.googleapis.com/google.events.cloud.audit.v1.LogEntryData",
  "protoPayload": {
    "status": {},
    "authenticationInfo": {
      "principalEmail": "EXAMPLE_EMAIL"
    },
    "requestMetadata": {
      "callerIp": "EXAMPLE_IP",
      "callerSuppliedUserAgent": "EXAMPLE_USER_AGENT",
      "requestAttributes": {},
      "destinationAttributes": {}
    },
    "serviceName": "storage.googleapis.com",
    "methodName": "storage.objects.create",
    "authorizationInfo": [],
    "resourceName": "projects/_/buckets/BUCKET_NAME/objects/SOURCE_FOLDER/IMAGEFILE.jpg",
    "serviceData": {},
    "resourceLocation": {
      "currentLocations": []
    }
  },
  "insertId": "EXAMPLE_ID",
  "resource": {
    "type": "gcs_bucket",
    "labels": {
      "bucket_name": "BUCKET_NAME",
      "project_id": "PROJECT_ID",
      "location": "asia-east1"
    }
  },
  "timestamp": "2023-11-29T10:26:41.688857652Z",
  "severity": "INFO",
  "logName": "projects/PROJECT_ID/logs/cloudaudit.googleapis.com%2Fdata_access",
  "receiveTimestamp": "2023-11-29T10:26:42.596060Z"
}
```

Eventarc will automatically create a Pub/Sub topic and a subscription for the trigger. To ensure the large images are processed:

- `Acknowledgement deadline` must be set to a large number, e.g. 200 seconds. (default 10)
- Enable `Dead lettering` for failed messages. Dev, staging, and prod use the topic `image-resizer-failed`, with a maximum of 5 delivery attempts. `scripts/setup-infra.sh` sets this dead letter on the prod trigger subscription, restores the dev and staging acknowledgement deadline to 200 seconds, and leaves retry policies unchanged.
- In Retry policy, `Minimum backoff` must be set to a large number, e.g. 100 seconds. (default 10)
