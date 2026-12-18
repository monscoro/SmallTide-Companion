# Examples

Small, copy-pasteable API examples against a running companion
(`npm run build && npm start`, or `--mock` for a GPU-free run).
Base URL below assumes the default `http://127.0.0.1:8080`.

## 1. Create a frozen experiment

```bash
curl -s -X POST http://127.0.0.1:8080/api/experiments \
  -H 'Content-Type: application/json' \
  -d @examples/create-experiment.example.json
```

The response contains the experiment `id` with the frozen input and
baseline settings. From here on, runs against this experiment always use
that exact input.

## 2. Baseline + repeats + sweep (job-based)

```bash
EXP=<experiment-id>

# one baseline run
curl -s -X POST http://127.0.0.1:8080/api/experiments/$EXP/baseline -H 'Content-Type: application/json' -d '{}'

# repeated sampling: 5× identical input+settings
curl -s -X POST http://127.0.0.1:8080/api/experiments/$EXP/repeat \
  -H 'Content-Type: application/json' \
  -d '{"count": 5, "settings": {"temperature": 0.6, "seed": 42}}'

# parameter sweep: temperature ∈ {0.1, 0.6, 0.9, 1.2}, 2 trials each
curl -s -X POST http://127.0.0.1:8080/api/experiments/$EXP/sweep \
  -H 'Content-Type: application/json' \
  -d '{"param": "temperature", "values": [0.1, 0.6, 0.9, 1.2], "trialsPerSetting": 2}'

# poll a job returned above
curl -s http://127.0.0.1:8080/api/jobs/<job-id>
```

Notes: `seed` is only forwarded on profiles that support it (Qwen4;
see `docs/compatibility/CAPABILITY_MATRIX.md`). Every execution creates
new run records; replaying a recording (`GET /api/runs/<id>/replay`)
never triggers inference.

## 3. Compare + export

```bash
curl -s -X POST http://127.0.0.1:8080/api/runs/<run-a-id>/compare \
  -H 'Content-Type: application/json' -d '{"withRunId": "<run-b-id>"}'

curl -s http://127.0.0.1:8080/api/experiments/$EXP/export -o experiment.json
```

The export is the complete reproducible record: frozen input, requested
vs. effective settings with provenance, outputs, and raw + normalized
telemetry with quality/correlation labelling.
