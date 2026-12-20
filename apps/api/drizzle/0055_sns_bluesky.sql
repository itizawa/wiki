ALTER TABLE "wiki_sns_accounts" DROP CONSTRAINT "wiki_sns_accounts_provider_check";--> statement-breakpoint
ALTER TABLE "wiki_sns_accounts" ADD COLUMN "service_url" text;--> statement-breakpoint
ALTER TABLE "wiki_sns_accounts" ADD COLUMN "auth_server" text;--> statement-breakpoint
ALTER TABLE "wiki_sns_accounts" ADD COLUMN "dpop_key_enc" text;--> statement-breakpoint
ALTER TABLE "wiki_sns_accounts" ADD CONSTRAINT "wiki_sns_accounts_provider_check" CHECK ("wiki_sns_accounts"."provider" in ('x', 'bluesky'));