ROOT := $(abspath $(dir $(lastword $(MAKEFILE_LIST))))
PANEL_DIR := $(ROOT)/template/framework/panel
MISE_DIR := $(ROOT)/installer/desktop
FYSO_PROJECT_DIR ?= $(ROOT)/.data/dev-project
PORT ?= 5173
FYSO_PANEL_URL ?=

ifeq ($(strip $(FYSO_PANEL_URL)),)
FYSO_WEB_DOMAIN := $(shell sed -n 's/^[[:space:]]*FYSO_WEB_DOMAIN[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "$(FYSO_PROJECT_DIR)/mise.toml" 2>/dev/null | head -n 1)
FYSO_HTTP_PORT := $(shell sed -n 's/^[[:space:]]*FYSO_HTTP_PORT[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "$(FYSO_PROJECT_DIR)/mise.toml" 2>/dev/null | head -n 1)
ifneq ($(strip $(FYSO_WEB_DOMAIN)),)
ifneq ($(strip $(FYSO_HTTP_PORT)),)
FYSO_PANEL_URL := http://panel.$(FYSO_WEB_DOMAIN):$(FYSO_HTTP_PORT)
endif
endif
endif

export FYSO_PANEL_URL FYSO_PROJECT_DIR PORT

# `make dev` uses the project's live services; `make demo` uses only in-memory fixtures.
.PHONY: dev start demo require-panel-url panel-deps
require-panel-url:
	@if [ -z "$${FYSO_PANEL_URL:-}" ]; then \
	  echo "No generated project configuration found. Set FYSO_PROJECT_DIR or provide FYSO_PANEL_URL=http://panel.<domain>:<port>." >&2; \
	  exit 2; \
	fi

panel-deps:
	@if [ ! -x "$(PANEL_DIR)/node_modules/.bin/vite" ]; then \
	  mise -C "$(MISE_DIR)" exec -- npm --prefix "$(PANEL_DIR)" ci --no-audit --no-fund; \
	fi

dev: require-panel-url panel-deps
	@set -eu; \
	authority="$${FYSO_PANEL_URL#*://}"; \
	ui_host="$${authority%%:*}"; ui_host="$${ui_host%%/*}"; \
	echo "Fyso panel HMR: http://$$ui_host:$(PORT)/"; \
	exec mise -C "$(MISE_DIR)" exec -- npm --prefix "$(PANEL_DIR)" run dev -- --host 127.0.0.1 --port "$(PORT)"

start: dev

demo: panel-deps
	@echo "Fyso panel demo: http://127.0.0.1:$(PORT)/?mock=ready"; \
	exec env -u FYSO_PANEL_URL mise -C "$(MISE_DIR)" exec -- npm --prefix "$(PANEL_DIR)" run dev -- --host 127.0.0.1 --port "$(PORT)"
