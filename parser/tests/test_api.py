import base64


def post(client, data: bytes, password=None, expected_format=None):
    return client.post(
        "/parse",
        json={
            "file_b64": base64.b64encode(data).decode(),
            "password": password,
            "expected_format": expected_format,
        },
    )


def test_health(client) -> None:
    r = client.get("/health")
    assert r.status_code == 200


def test_locked_without_password(client, locked_pdf) -> None:
    r = post(client, locked_pdf)
    assert r.status_code == 422
    assert r.json() == {"error": "password_required"}


def test_wrong_password(client, locked_pdf) -> None:
    r = post(client, locked_pdf, password="nope")
    assert r.status_code == 422
    assert r.json() == {"error": "password_incorrect"}


def test_correct_password_opens(client, locked_pdf, password) -> None:
    # Opens fine; no format module recognises the blank page.
    r = post(client, locked_pdf, password=password)
    assert r.status_code == 422
    assert r.json() == {"error": "unsupported_format"}


def test_random_pdf_unsupported(client, plain_pdf) -> None:
    r = post(client, plain_pdf)
    assert r.status_code == 422
    assert r.json() == {"error": "unsupported_format"}


def test_garbage_bytes_unreadable(client) -> None:
    r = post(client, b"this is not a pdf at all")
    assert r.status_code == 422
    assert r.json() == {"error": "unreadable_pdf"}


def test_bad_base64_unreadable(client) -> None:
    r = client.post("/parse", json={"file_b64": "!!!not base64!!!"})
    assert r.status_code == 422
    assert r.json() == {"error": "unreadable_pdf"}


def test_missing_file_is_invalid_request(client) -> None:
    r = client.post("/parse", json={"password": "hunter2"})
    assert r.status_code == 400
    assert r.json() == {"error": "invalid_request"}
    assert "hunter2" not in r.text


def test_wrong_type_is_invalid_request(client) -> None:
    r = client.post("/parse", json={"file_b64": 12})
    assert r.status_code == 400
    assert r.json() == {"error": "invalid_request"}


def test_owner_password_only_opens_without_password(client, owner_only_pdf) -> None:
    r = post(client, owner_only_pdf)
    assert r.json() == {"error": "unsupported_format"}


def test_owner_password_only_ignores_supplied_password(client, owner_only_pdf) -> None:
    r = post(client, owner_only_pdf, password="anything")
    assert r.json() == {"error": "unsupported_format"}


def test_unused_password_on_plain_pdf_ok(client, plain_pdf) -> None:
    r = post(client, plain_pdf, password="whatever")
    assert r.json() == {"error": "unsupported_format"}
