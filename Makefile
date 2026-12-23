.PHONY: help setup check-setup check-platform build demo-gcd check-retrosoc demo-retrosoc clean install-deps install-apt-deps install-tools

PDK_ROOT ?= ./pdk/icsprout55-pdk
ECC_BIN ?= $(if $(wildcard ecc/.venv/bin/ecc),$(CURDIR)/ecc/.venv/bin/ecc,ecc)
GCD_WS ?= ./ws/gcd
RETROSOC_WS ?= ./ws/retrosoc

help:
	@echo "Targets:"
	@echo "  make install-deps - Install system dependencies and tools (Node.js, pnpm, Rust, uv)"
	@echo "  make install-apt-deps - Install system build libraries only (apt packages, requires Ubuntu)"
	@echo "  make install-tools    - Install CLI tools only (Node.js, pnpm, Rust, uv)"
	@echo "  make setup      - Init submodules and setup PDK"
	@echo "  make build      - Build ECOS Studio bundle"
	@echo "  make demo-gcd   - Run GCD demo"
	@echo "  make check-retrosoc - Prepare and check the retroSoC Mini core project"
	@echo "  make demo-retrosoc - Run the retroSoC Mini core flow"

install-apt-deps:
	@. /etc/os-release && \
	if [ "$$ID" != "ubuntu" ]; then \
	    echo "Error: install-deps requires Ubuntu (detected: $$ID)"; \
	    exit 1; \
	fi
	@echo "==> Installing apt dependencies..."
	@. /etc/os-release && \
	if dpkg --compare-versions "$$VERSION_ID" ge 24.04; then \
	    ASOUND_PACKAGE=libasound2t64; \
	else \
	    ASOUND_PACKAGE=libasound2; \
	fi; \
	sudo apt-get update && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y \
	    git curl ca-certificates build-essential pkg-config \
	    python3 python3-venv python3-pip python3-dev \
	    libgtk-3-dev libgtk-3-bin libwebkit2gtk-4.1-dev \
	    libcairo2-dev libpango1.0-dev libgdk-pixbuf-2.0-dev \
	    libglib2.0-dev libglib2.0-bin librsvg2-dev \
	    libnss3 libnspr4 libatk-bridge2.0-0 libcups2 libdrm2 \
	    libx11-xcb1 libxcomposite1 libxdamage1 libxrandr2 libgbm1 \
	    libxkbcommon0 libxkbcommon-dev libx11-dev libxcursor-dev \
	    libxi-dev libxrandr-dev libwayland-dev libgl1-mesa-dev \
	    libxss1 libxtst6 $$ASOUND_PACKAGE \
	    cmake ninja-build tcl-dev \
	    libgflags-dev libgoogle-glog-dev libboost-all-dev libgtest-dev \
	    flex libeigen3-dev libunwind-dev libmetis-dev libgmp-dev bison \
	    libhwloc-dev libcurl4-openssl-dev libtbb-dev \
	    patchelf jq wget

install-tools:
	@echo "==> Installing Node.js (LTS)..."
	curl -fsSL https://deb.nodesource.com/setup_lts.x | sudo bash -
	sudo apt-get install -y nodejs && sudo rm -rf /var/lib/apt/lists/*
	@echo "==> Installing pnpm..."
	npm install -g --prefix ~/.local pnpm
	@echo "==> Installing Rust..."
	curl https://sh.rustup.rs -sSf | sh -s -- -y --no-modify-path
	@echo "==> Installing uv..."
	curl -LsSf https://astral.sh/uv/install.sh | env INSTALLER_NO_MODIFY_PATH=1 sh
	@echo ""
	@echo "Done. Ensure the following are in your PATH (add to ~/.bashrc or ~/.zshrc):"
	@echo '  export PATH="$$HOME/.local/bin:$$HOME/.cargo/bin:$$PATH"'

install-deps: install-apt-deps install-tools

setup:
	@if command -v uv >/dev/null 2>&1 && \
	    command -v cargo >/dev/null 2>&1 && \
	    command -v node >/dev/null 2>&1 && \
	    command -v pnpm >/dev/null 2>&1; then \
	    echo "uv, cargo, node, pnpm found on PATH -- skipping install-deps"; \
	    echo "Note: if build fails, run 'make install-apt-deps' for system libraries"; \
	    DEPS_SKIPPED=true; \
	else \
	    $(MAKE) install-deps && \
	    DEPS_SKIPPED=false; \
	fi && \
	git submodule update --init --recursive && \
	$(MAKE) setup-pdk && \
	echo "timestamp=$$(date +%Y-%m-%dT%H:%M:%S%z)" > .setup-done && \
	echo "deps_skipped=$$DEPS_SKIPPED" >> .setup-done && \
	echo "uv=$$(command -v uv) ($$(uv --version 2>/dev/null))" >> .setup-done && \
	echo "pnpm=$$(command -v pnpm) ($$(pnpm --version 2>/dev/null))" >> .setup-done

.PHONY: setup-pdk
setup-pdk:
	@set -eu; cd "$(PDK_ROOT)"; \
	if [ "$$(cat VERSION)" != ics55-v2 ]; then \
		echo "Expected the mainline ICS55 9T PDK (VERSION=ics55-v2)." >&2; exit 1; \
	fi; \
	manifest=sha256/release-files.sha256; \
	if [ ! -f "$$manifest" ]; then manifest=release-files.sha256; fi; \
	if [ ! -s "$$manifest" ]; then \
		echo "Missing ICS55 release file checksums." >&2; exit 1; \
	fi; \
	sha256sum --status --check "$$manifest" || $(MAKE) unzip

check-setup:
	@if [ ! -f .setup-done ]; then \
		echo "Error: Please run 'make setup' before this target."; \
		exit 1; \
	fi

check-platform:
	@if [ "$$(uname -s)" != "Linux" ] || [ "$$(uname -m)" != "x86_64" ]; then \
		echo "Error: ECOS Studio release builds currently require Linux x86_64 with glibc >= 2.34."; \
		exit 1; \
	fi; \
	GLIBC_VERSION=$$(getconf GNU_LIBC_VERSION 2>/dev/null | awk '{ print $$2 }'); \
	GLIBC_MAJOR=$$(printf '%s\n' "$$GLIBC_VERSION" | awk -F. '{ print $$1 }'); \
	GLIBC_MINOR=$$(printf '%s\n' "$$GLIBC_VERSION" | awk -F. '{ print $$2 }' | sed 's/[^0-9].*//'); \
	GLIBC_MAJOR=$${GLIBC_MAJOR:-0}; \
	GLIBC_MINOR=$${GLIBC_MINOR:-0}; \
	if [ "$$GLIBC_MAJOR" -lt 2 ] || { [ "$$GLIBC_MAJOR" -eq 2 ] && [ "$$GLIBC_MINOR" -lt 34 ]; }; then \
		echo "Error: ECOS Studio release builds require glibc >= 2.34 (detected: $${GLIBC_VERSION:-unknown})."; \
		exit 1; \
	fi

build: check-setup check-platform
	bash .github/scripts/build-binaries.sh
	@cd ecos/gui && pnpm run --filter @ecos-studio/desktop-electron package
	ln -sf ecos/gui/apps/desktop-electron/release build

clean:
	rm -rf build ecc/build ecc/dist ecos/chip-viewer/target ecos/gui/apps/desktop-electron/release ecos/gui/apps/desktop-electron/dist
	@rm -f .setup-done

demo-gcd: export ECC_PDK_ROOT := $(abspath $(PDK_ROOT))
demo-gcd: check-setup
	"$(ECC_BIN)" init "$(GCD_WS)" --example gcd
	"$(ECC_BIN)" check --project "$(GCD_WS)"
	"$(ECC_BIN)" run --project "$(GCD_WS)"

# Let retroSoC generate its own 9T sources, constraints and project settings.
check-retrosoc: check-setup
	# setup-mpw also installs the Hazard3 management core needed by Mini.
	$(MAKE) -C ip/retroSoC CONFIG=configs/ics55-ecc.mk \
		setup-mpw setup-openc906 setup-clusterip setup-ip
	@set -eu; ecc=$$(command -v "$(ECC_BIN)"); \
	$(MAKE) -C ip/retroSoC CONFIG=configs/ics55-ecc.mk \
		ECC_BIN="$$(realpath "$$ecc")" ECC_PDK_ROOT="$(abspath $(PDK_ROOT))" \
		ECC_PROJECT_DIR="$(abspath $(RETROSOC_WS))" ecc-check

demo-retrosoc: check-retrosoc
	"$(ECC_BIN)" run --project "$(RETROSOC_WS)"
