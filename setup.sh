#!/usr/bin/env bash
set -e

# ANSI Colors
CYAN='\033[0;36m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m' # No Color

# ----------------------------------------------------
# LOGGING HELPERS
# ----------------------------------------------------
log_step() {
    echo -e "\n${CYAN}→ $1${NC}"
}

log_success() {
    echo -e "${GREEN}✓ $1${NC}"
}

log_warning() {
    echo -e "${YELLOW}⚠ $1${NC}"
}

log_error() {
    echo -e "${RED}Error: $1${NC}"
}

log_info() {
    echo -e "$1"
}

# ----------------------------------------------------
# SETUP FUNCTIONS
# ----------------------------------------------------
check_prerequisites() {
    log_step "Checking prerequisites..."
    if ! command -v node &> /dev/null || ! command -v npm &> /dev/null; then
        log_error "Node.js (>=22.5, see .nvmrc) and npm are required."
        exit 1
    fi
    if ! node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 5) ? 0 : 1)'; then
        log_error "Node.js >=22.5 is required (found $(node -v))."
        exit 1
    fi
    log_success "Found node $(node -v) and npm"
}

install_dependencies() {
    log_step "Installing dependencies..."

    # [COMMAND] Install every workspace's dependencies
    npm ci

    # [COMMAND] Build the UI and the server
    npm run build:ui
    npm run build -w @insights-for-gitlab/core
    npm run build -w @insights-for-gitlab/server

    log_success "Dependencies installed and the dashboard built successfully."
}

setup_environment() {
    log_step "Checking environment configuration..."

    if [ -f .env ]; then
        log_success ".env already exists. Preserving your configuration."
    else
        if [ -f .env.example ]; then
            # [COMMAND] Copy environment template
            cp .env.example .env
            log_success "Created .env from .env.example template."
        else
            log_warning ".env.example not found. Skipping .env creation."
        fi
    fi
}

generate_test_data() {
    log_info "\n${CYAN}Generating synthetic data...${NC}"
    # [COMMAND] Run the seeder (writes data/insights.db)
    npm run seed -- --count 1000 --inject-errors
    log_success "Synthetic data generated."
}

setup_local_data() {
    log_step "Local Demo Setup"

    if [ -f data/insights.db ]; then
        log_success "A local database (data/insights.db) already exists."
        read -p "Would you like to reseed the synthetic projects? [y/N]: " regen_choice

        if [[ "$regen_choice" =~ ^[Yy]$ ]]; then
            generate_test_data
        fi
        print_success_local
    else
        log_info "Would you like to seed synthetic test data to explore the dashboard locally?"
        log_warning "Note: This is recommended if you don't have a GitLab instance ready."
        read -p "Generate synthetic data now? [y/N]: " seed_choice

        if [[ "$seed_choice" =~ ^[Yy]$ ]]; then
            generate_test_data
            print_success_local
        else
            log_warning "Skipped synthetic data generation."
            print_success_manual
        fi
    fi
}

# ----------------------------------------------------
# FINAL OUTPUTS
# ----------------------------------------------------
print_success_local() {
    echo -e "\n${GREEN}=======================================${NC}"
    echo -e "${GREEN}           Setup Complete!             ${NC}"
    echo -e "${GREEN}=======================================${NC}"
    echo -e "\nTo start the dashboard, run:"
    echo -e "  ${CYAN}npm run start:server${NC}"
    echo -e "\nThen open http://localhost:8501 in your browser."
    echo -e "\nFor full documentation, see README.md."
}

print_success_manual() {
    echo -e "\n${GREEN}=======================================${NC}"
    echo -e "${GREEN}           Setup Complete!             ${NC}"
    echo -e "${GREEN}=======================================${NC}"
    echo -e "\nNext steps for live GitLab sync:"
    echo -e "1. Edit ${CYAN}.env${NC} and add your GITLAB_URL, GITLAB_TOKEN, and PROJECT_IDS."
    echo -e "2. Start the dashboard: ${CYAN}npm run start:server${NC}"
    echo -e "3. Unlock Edit as admin and run a sync, or set SYNC_INTERVAL_MINUTES in ${CYAN}.env${NC}."
    echo -e "\nFor full documentation, see README.md."
}

# ----------------------------------------------------
# MAIN EXECUTION
# ----------------------------------------------------
echo -e "${CYAN}=======================================${NC}"
echo -e "${CYAN}   Insights for GitLab Setup Script   ${NC}"
echo -e "${CYAN}=======================================${NC}"

check_prerequisites
install_dependencies
setup_environment
setup_local_data
