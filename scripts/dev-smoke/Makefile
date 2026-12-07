.PHONY: up prepare walkthrough connect connect-member doctor down e2e e2e-preflight

up prepare walkthrough connect connect-member doctor down:
	@./environments.sh $@

e2e:
	@bash ./e2e.sh

e2e-preflight:
	@bash ./e2e.sh --preflight-only
