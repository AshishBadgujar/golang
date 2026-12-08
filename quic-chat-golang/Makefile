.PHONY: help certs proto run test

help:
	@echo "Targets:"
	@echo "  certs  Create local TLS certs"
	@echo "  proto  Generate protobuf code with buf"
	@echo "  run    Run the Go app"
	@echo "  test   Run Go tests"

certs:
	./scripts/create-local-cert.sh

proto:
	./scripts/generate-protobuf.sh

run:
	go run ./cmd/gateway

test:
	go test ./...

