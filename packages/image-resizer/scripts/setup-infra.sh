#!/usr/bin/env bash
set -euo pipefail

# Moves the existing image-resizer Eventarc triggers off the default compute
# service account, and sets the prod trigger subscription dead letter to
# image-resizer-failed. Does not recreate triggers or change filters or retry
# policies. Updating a trigger service account can reset the subscription ack
# deadline, so dev and staging are set back to 200 seconds.
project=kids-reporter
region=asia-east1
project_number=496849015885
default_sa="${project_number}-compute@developer.gserviceaccount.com"
pubsub_sa="service-${project_number}@gcp-sa-pubsub.iam.gserviceaccount.com"

if [[ $# -ne 2 || "${1:-}" != --apply || "${2:-}" != *@* || "${2:-}" == -* ]]; then
  echo "Usage: bash $0 --apply YOUR_ACCOUNT_EMAIL"
  echo "Creates the Eventarc trigger service accounts, grants Eventarc Event Receiver and roles/run.invoker, updates the existing image-resizer triggers, restores the dev and staging ack deadline to 200 seconds, and sets the prod subscription dead letter to image-resizer-failed."
  exit 1
fi

gcloud_args=(--project="$project" --account="$2" --quiet)

trigger_sa() {
  printf '%s\n' "sa-kids-${1}-eventarc@${project}.iam.gserviceaccount.com"
}

triggers=(dev-imageresizer-cal staging-imageresizer-cal imageresizer-cal)
services=(dev-image-resizer staging-image-resizer prod-image-resizer)
environments=(nonprod nonprod prod)

read_trigger() {
  gcloud eventarc triggers describe "$1" "${gcloud_args[@]}" --location="$region" \
    --format='value(serviceAccount,destination.cloudRun.service,destination.cloudRun.path,destination.cloudRun.region)'
}

check_trigger() {
  local trigger="$1" service="$2" expected="$3" settings sa dest path trigger_region
  if ! settings="$(read_trigger "$trigger")"; then
    echo "Could not read Eventarc trigger: $trigger" >&2
    exit 1
  fi
  IFS=$'\t' read -r sa dest path trigger_region <<< "$settings"
  if [[ -z "$sa" ]]; then
    echo "Missing Eventarc trigger: $trigger" >&2
    exit 1
  fi
  if [[ "$dest" != "$service" || "$path" != "/" || "$trigger_region" != "$region" ]]; then
    echo "Conflicting Eventarc trigger destination: $trigger service=${dest} path=${path} region=${trigger_region}" >&2
    exit 1
  fi
  if [[ "$sa" != "$default_sa" && "$sa" != "$expected" ]]; then
    echo "Conflicting Eventarc trigger service account: $trigger $sa" >&2
    exit 1
  fi
}

# Validate every trigger before creating accounts or changing IAM.
index=0
while [[ "$index" -lt 3 ]]; do
  check_trigger "${triggers[$index]}" "${services[$index]}" "$(trigger_sa "${environments[$index]}")"
  index=$((index + 1))
done

dead_letter_topic=image-resizer-failed
max_delivery_attempts=5

if ! gcloud pubsub topics describe "$dead_letter_topic" "${gcloud_args[@]}" --format='value(name)' >/dev/null; then
  echo "Missing dead-letter topic: $dead_letter_topic" >&2
  exit 1
fi
if ! failed_topic="$(gcloud pubsub subscriptions describe "$dead_letter_topic" "${gcloud_args[@]}" --format='value(topic)')"; then
  echo "Missing dead-letter subscription: $dead_letter_topic" >&2
  exit 1
fi
if [[ "${failed_topic##*/}" != "$dead_letter_topic" ]]; then
  echo "Conflicting dead-letter subscription: $dead_letter_topic topic=${failed_topic}" >&2
  exit 1
fi

prod_subscription="$(gcloud eventarc triggers describe imageresizer-cal "${gcloud_args[@]}" --location="$region" \
  --format='value(transport.pubsub.subscription)')"
prod_subscription="${prod_subscription##*/}"
if [[ -z "$prod_subscription" ]]; then
  echo "Missing Pub/Sub subscription for Eventarc trigger: imageresizer-cal" >&2
  exit 1
fi

policy="$(gcloud pubsub subscriptions describe "$prod_subscription" "${gcloud_args[@]}" \
  --format='value(deadLetterPolicy.deadLetterTopic,deadLetterPolicy.maxDeliveryAttempts)')"
IFS=$'\t' read -r current_dead_letter current_attempts <<< "$policy"
current_dead_letter="${current_dead_letter##*/}"
if [[ -n "$current_dead_letter" && "$current_dead_letter" != "$dead_letter_topic" ]]; then
  echo "Conflicting dead-letter topic: $prod_subscription $current_dead_letter" >&2
  exit 1
fi

existing_accounts="$(gcloud iam service-accounts list "${gcloud_args[@]}" --format='value(email)')"

for environment in nonprod prod; do
  name="sa-kids-${environment}-eventarc"
  email="$(trigger_sa "$environment")"
  case $'\n'"$existing_accounts"$'\n' in
    *$'\n'"$email"$'\n'*)
      echo "Exists, unchanged: $email"
      ;;
    *)
      echo "Create: $email"
      gcloud iam service-accounts create "$name" "${gcloud_args[@]}" \
        --display-name="Kids Reporter ${environment} Eventarc trigger" \
        --description="Invokes Kids Reporter ${environment} image-resizer from Eventarc." \
        --format=none
      ;;
  esac
  disabled="$(gcloud iam service-accounts describe "$email" "${gcloud_args[@]}" --format='value(disabled)')"
  if [[ "$disabled" == True || "$disabled" == true ]]; then
    echo "Account is disabled; review manually: $email" >&2
    exit 1
  fi
  gcloud projects add-iam-policy-binding "$project" "${gcloud_args[@]}" \
    --member="serviceAccount:${email}" --role=roles/eventarc.eventReceiver \
    --condition=None --format=none
  gcloud iam service-accounts add-iam-policy-binding "$email" "${gcloud_args[@]}" \
    --member="serviceAccount:${pubsub_sa}" --role=roles/iam.serviceAccountTokenCreator \
    --condition=None --format=none
done

index=0
while [[ "$index" -lt 3 ]]; do
  email="$(trigger_sa "${environments[$index]}")"
  gcloud run services add-iam-policy-binding "${services[$index]}" "${gcloud_args[@]}" \
    --region="$region" --member="serviceAccount:${email}" --role=roles/run.invoker \
    --condition=None --format=none
  index=$((index + 1))
done

index=0
while [[ "$index" -lt 3 ]]; do
  trigger="${triggers[$index]}"
  service="${services[$index]}"
  email="$(trigger_sa "${environments[$index]}")"
  settings="$(read_trigger "$trigger")"
  IFS=$'\t' read -r sa dest path trigger_region <<< "$settings"
  if [[ "$sa" == "$default_sa" ]]; then
    echo "Update trigger service account: $trigger -> $email"
    gcloud eventarc triggers update "$trigger" "${gcloud_args[@]}" --location="$region" \
      --service-account="$email" --destination-run-service="$service" \
      --destination-run-region="$region" --destination-run-path="/" --format=none
  fi
  settings="$(read_trigger "$trigger")"
  IFS=$'\t' read -r sa dest path trigger_region <<< "$settings"
  if [[ "$sa" != "$email" || "$dest" != "$service" || "$path" != "/" || "$trigger_region" != "$region" ]]; then
    echo "Eventarc trigger did not reach the expected identity: $trigger service=${dest} path=${path} region=${trigger_region} serviceAccount=${sa}" >&2
    exit 1
  fi
  index=$((index + 1))
done

index=0
while [[ "$index" -lt 2 ]]; do
  trigger="${triggers[$index]}"
  subscription="$(gcloud eventarc triggers describe "$trigger" "${gcloud_args[@]}" --location="$region" \
    --format='value(transport.pubsub.subscription)')"
  subscription="${subscription##*/}"
  if [[ -z "$subscription" ]]; then
    echo "Missing Pub/Sub subscription for Eventarc trigger: $trigger" >&2
    exit 1
  fi
  current_ack="$(gcloud pubsub subscriptions describe "$subscription" "${gcloud_args[@]}" \
    --format='value(ackDeadlineSeconds)')"
  if [[ "$current_ack" != 200 ]]; then
    echo "Restore subscription ack deadline: $subscription -> 200"
    gcloud pubsub subscriptions update "$subscription" "${gcloud_args[@]}" \
      --ack-deadline=200 --format=none
  fi
  current_ack="$(gcloud pubsub subscriptions describe "$subscription" "${gcloud_args[@]}" \
    --format='value(ackDeadlineSeconds)')"
  if [[ "$current_ack" != 200 ]]; then
    echo "Subscription ack deadline did not reach the expected setting: $subscription ack=${current_ack}" >&2
    exit 1
  fi
  index=$((index + 1))
done

prod_subscription="$(gcloud eventarc triggers describe imageresizer-cal "${gcloud_args[@]}" --location="$region" \
  --format='value(transport.pubsub.subscription)')"
prod_subscription="${prod_subscription##*/}"
if [[ -z "$prod_subscription" ]]; then
  echo "Missing Pub/Sub subscription for Eventarc trigger: imageresizer-cal" >&2
  exit 1
fi

policy="$(gcloud pubsub subscriptions describe "$prod_subscription" "${gcloud_args[@]}" \
  --format='value(deadLetterPolicy.deadLetterTopic,deadLetterPolicy.maxDeliveryAttempts)')"
IFS=$'\t' read -r current_dead_letter current_attempts <<< "$policy"
current_dead_letter="${current_dead_letter##*/}"
if [[ -n "$current_dead_letter" && "$current_dead_letter" != "$dead_letter_topic" ]]; then
  echo "Conflicting dead-letter topic: $prod_subscription $current_dead_letter" >&2
  exit 1
fi

gcloud pubsub topics add-iam-policy-binding "$dead_letter_topic" "${gcloud_args[@]}" \
  --member="serviceAccount:${pubsub_sa}" --role=roles/pubsub.publisher \
  --format=none
gcloud pubsub subscriptions add-iam-policy-binding "$prod_subscription" "${gcloud_args[@]}" \
  --member="serviceAccount:${pubsub_sa}" --role=roles/pubsub.subscriber \
  --format=none

if [[ "$current_dead_letter" != "$dead_letter_topic" || "$current_attempts" != "$max_delivery_attempts" ]]; then
  echo "Update prod subscription dead letter: $prod_subscription -> $dead_letter_topic"
  gcloud pubsub subscriptions update "$prod_subscription" "${gcloud_args[@]}" \
    --dead-letter-topic="$dead_letter_topic" \
    --max-delivery-attempts="$max_delivery_attempts" --format=none
fi

policy="$(gcloud pubsub subscriptions describe "$prod_subscription" "${gcloud_args[@]}" \
  --format='value(deadLetterPolicy.deadLetterTopic,deadLetterPolicy.maxDeliveryAttempts)')"
IFS=$'\t' read -r current_dead_letter current_attempts <<< "$policy"
current_dead_letter="${current_dead_letter##*/}"
if [[ "$current_dead_letter" != "$dead_letter_topic" || "$current_attempts" != "$max_delivery_attempts" ]]; then
  echo "Prod subscription dead letter did not reach the expected setting: $prod_subscription topic=${current_dead_letter} attempts=${current_attempts}" >&2
  exit 1
fi

echo "Eventarc trigger service accounts are in place."
