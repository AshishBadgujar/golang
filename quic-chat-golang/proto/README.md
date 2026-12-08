# Protobuf

The protobuf source of truth lives in:

```text
chat/v1/chat.proto
```

Generated Go code is intended to land under:

```text
../internal/protobuf/gen/
```

Run generation from the repository root:

```sh
./scripts/generate-protobuf.sh
```
