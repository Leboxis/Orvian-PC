    use super::*;
    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[tokio::test]
    async fn test_envelope_success_and_cursor_pagination() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/1/files"))
            .and(header("authorization", "Bearer tok-123"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": [{
                    "id": 10,
                    "name": "Roadmap.pdf",
                    "type": "file",
                    "parent_id": 1,
                    "size": 4096,
                    "has_thumbnail": true,
                    "is_favorite": true,
                    "categories": [{ "category_id": 3 }]
                }],
                "cursor": "abc",
                "has_more": true
            })))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok-123".into())).unwrap();
        let page = client
            .list_directory(1, None, 100, "last_modified_at", "desc")
            .await
            .unwrap();
        assert_eq!(page.files.len(), 1);
        assert_eq!(page.files[0].id, 10);
        assert_eq!(page.files[0].name, "Roadmap.pdf");
        assert!(page.files[0].has_thumbnail);
        assert!(page.files[0].is_favorite);
        assert_eq!(page.files[0].categories[0].resolved_id(), Some(3));
        assert_eq!(page.cursor.as_deref(), Some("abc"));
        assert!(page.has_more);
    }

    #[tokio::test]
    async fn test_http_401_maps_to_auth_required() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/2/drive/871043"))
            .respond_with(ResponseTemplate::new(401).set_body_json(serde_json::json!({
                "result": "error",
                "error": { "code": "not_authorized", "description": "Invalid token" }
            })))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("bad".into())).unwrap();
        let err = client.get_drive_info().await.unwrap_err();
        assert!(matches!(err, AppError::AuthRequired));
    }

    #[tokio::test]
    async fn test_async_envelope_polls_until_executed() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/3/drive/871043/files/archives"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "asynchronous",
                "data": { "uuid": "t-1" }
            })))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/1/async/tasks/t-1"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": {
                    "uuid": "t-1",
                    "status": "executed",
                    "response": { "uuid": "arch-99" }
                }
            })))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok".into())).unwrap();
        let archive = client.build_archive(&[10, 11]).await.unwrap();
        assert_eq!(archive.uuid, "arch-99");
    }

    #[tokio::test]
    async fn test_api_error_envelope_preserves_code_and_description() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/2/drive/871043"))
            .respond_with(ResponseTemplate::new(422).set_body_json(serde_json::json!({
                "result": "error",
                "error": { "code": "object_not_found", "description": "Missing" }
            })))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok".into())).unwrap();
        let err = client.get_drive_info().await.unwrap_err();
        match err {
            AppError::Api {
                code,
                description,
                status,
            } => {
                assert_eq!(code, "object_not_found");
                assert_eq!(description, "Missing");
                assert_eq!(status, 422);
            }
            other => panic!("expected Api error, got {:?}", other),
        }
    }

    #[tokio::test]
    async fn test_build_archive_sends_file_ids_key_and_v3_supported_by_sets_thumbnail() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/3/drive/871043/files/archives"))
            .and(wiremock::matchers::body_json(serde_json::json!({ "file_ids": [10, 11] })))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": { "uuid": "zip-1" }
            })))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/1/files"))
            .and(wiremock::matchers::query_param("order_by[]", "name"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": [{
                    "id": 22,
                    "name": "shot.png",
                    "type": "file",
                    "supported_by": ["thumbnail", "preview"]
                }]
            })))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok".into())).unwrap();
        assert_eq!(client.build_archive(&[10, 11]).await.unwrap().uuid, "zip-1");
        let page = client.list_directory(1, None, 200, "name", "asc").await.unwrap();
        assert!(page.files[0].has_thumbnail);
    }

    #[tokio::test]
    async fn test_finish_upload_session_parses_nested_file_and_text_preview_caps_size() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/3/drive/871043/upload/session/sess-1/finish"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": {
                    "token": "sess-1",
                    "result": true,
                    "file": { "id": 99, "name": "big.bin", "type": "file" }
                }
            })))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/2/drive/871043/files/50/download"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(vec![b'a'; 128]))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok".into())).unwrap();
        let file = client.finish_upload_session(None, "sess-1", 1_700_000_000).await.unwrap();
        assert_eq!(file.id, 99);
        let preview = client.read_text_preview(50, 64).await.unwrap();
        assert!(preview.0);
    }

    #[tokio::test]
    async fn test_list_recent_files_prefers_v3_activities_and_falls_back() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/activities"))
            .and(wiremock::matchers::query_param("actions[]", "file_create"))
            .and(wiremock::matchers::query_param("depth", "unlimited"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": [
                    {
                        "created_at": 1_700_000_100,
                        "file": { "id": 77, "name": "recent.mp4", "type": "file", "supported_by": ["thumbnail"] }
                    },
                    {
                        "created_at": 1_700_000_050,
                        "file": null
                    }
                ]
            })))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok".into())).unwrap();
        let page = client.list_recent_files(None, 24).await.unwrap();
        assert_eq!(page.files.len(), 1);
        assert_eq!(page.files[0].id, 77);
        assert!(page.files[0].has_thumbnail);
    }

    #[tokio::test]
    async fn test_shuffle_uses_limit_1000_and_caches_until_mutation() {
        use wiremock::matchers::query_param;

        let server = MockServer::start().await;
        let files_body = serde_json::json!({
            "result": "success",
            "data": [
                { "id": 10, "name": "Clip.mp4", "type": "file", "parent_id": 1, "size": 4096, "mime_type": "video/mp4" },
                { "id": 11, "name": "Photo.jpg", "type": "file", "parent_id": 1, "size": 2048, "mime_type": "image/jpeg" }
            ],
            "has_more": false
        });
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/1/files"))
            .and(query_param("limit", "1000"))
            .and(header("authorization", "Bearer tok-123"))
            .respond_with(ResponseTemplate::new(200).set_body_json(files_body))
            .mount(&server)
            .await;
        Mock::given(method("DELETE"))
            .and(path("/2/drive/871043/files/10"))
            .and(header("authorization", "Bearer tok-123"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": {}
            })))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok-123".into())).unwrap();
        let list_hits = || async {
            server
                .received_requests()
                .await
                .unwrap_or_default()
                .iter()
                    .filter(|r| r.url.as_str().contains("/files/1/files"))
                    .filter(|r| r.url.as_str().contains("limit=1000"))
                    .count()
        };

        let first = client
            .pick_random_media("drive", Some(1), None, None, None)
            .await
            .unwrap()
            .expect("expected a picked media");
        assert!(first.id == 10 || first.id == 11);
        assert_eq!(list_hits().await, 1);

        let second = client
            .pick_random_media("drive", Some(1), None, None, None)
            .await
            .unwrap()
            .expect("expected a picked media");
        assert!(second.id == 10 || second.id == 11);
        assert_eq!(
            list_hits().await, 1,
            "second pick must be served from the shuffle cache without a new API call"
        );

        client.trash_file(10).await.unwrap();
        let third = client
            .pick_random_media("drive", Some(1), None, None, None)
            .await
            .unwrap()
            .expect("expected a picked media");
        assert_eq!(
            list_hits().await, 2,
            "mutation must invalidate the shuffle cache so the next pick refetches"
        );
        assert!(third.id == 10 || third.id == 11);
    }

    #[tokio::test]
    async fn test_shuffle_falls_back_to_200_when_limit_1000_rejected() {
        use wiremock::matchers::query_param;

        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/1/files"))
            .and(query_param("limit", "1000"))
            .and(header("authorization", "Bearer tok-123"))
            .respond_with(ResponseTemplate::new(400).set_body_json(serde_json::json!({
                "result": "error",
                "error": { "code": "invalid_limit", "description": "limit must be <= 200" }
            })))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/1/files"))
            .and(query_param("limit", "200"))
            .and(header("authorization", "Bearer tok-123"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": [
                    { "id": 12, "name": "Movie.mp4", "type": "file", "parent_id": 1, "size": 8192, "mime_type": "video/mp4" }
                ],
                "has_more": false
            })))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok-123".into())).unwrap();
        let picked = client
            .pick_random_media("drive", Some(1), None, None, None)
            .await
            .unwrap()
            .expect("expected a picked media despite rejected limit=1000");
        assert_eq!(picked.id, 12);
    }

    #[tokio::test]
    async fn test_update_text_file_uses_file_id_without_conflict() {
        use wiremock::matchers::{body_bytes, query_param, query_param_is_missing};

        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/3/drive/871043/upload"))
            .and(query_param("file_id", "42"))
            .and(query_param("total_size", "11"))
            .and(query_param_is_missing("conflict"))
            .and(header("authorization", "Bearer tok-123"))
            .and(body_bytes(b"hello world"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": {
                    "id": 42,
                    "name": "notes.txt",
                    "type": "file",
                    "parent_id": 1,
                    "size": 11,
                    "supported_by": []
                }
            })))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok-123".into())).unwrap();
        let updated = client.update_text_file(42, b"hello world").await.unwrap();
        assert_eq!(updated.id, 42);
        assert_eq!(updated.size, Some(11));
    }

    #[tokio::test]
    async fn test_list_special_falls_back_from_1000_to_200() {
        use wiremock::matchers::query_param;

        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/favorites"))
            .and(query_param("limit", "1000"))
            .respond_with(ResponseTemplate::new(400).set_body_json(serde_json::json!({
                "result": "error",
                "error": { "code": "invalid_limit", "description": "limit must be <= 200" }
            })))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/favorites"))
            .and(query_param("limit", "200"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": [
                    { "id": 5, "name": "Fav.txt", "type": "file", "is_favorite": true }
                ],
                "has_more": false
            })))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok-123".into())).unwrap();
        let page = client
            .list_special("files/favorites", None, 1000, None, None)
            .await
            .unwrap();
        assert_eq!(page.files.len(), 1);
        assert_eq!(page.files[0].id, 5);
    }

    #[tokio::test]
    async fn test_favorites_omits_capabilities_and_marks_items_favorite() {
        use wiremock::matchers::query_param;

        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/favorites"))
            .and(query_param("with", "categories,supported_by"))
            .and(query_param("limit", "100"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": [
                    { "id": 8, "name": "Star.png", "type": "file", "supported_by": ["thumbnail"] }
                ],
                "has_more": false
            })))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok-123".into())).unwrap();
        let page = client
            .list_special("files/favorites", None, 100, None, None)
            .await
            .unwrap();
        assert_eq!(page.files.len(), 1);
        assert!(page.files[0].is_favorite);
        assert!(page.files[0].has_thumbnail);
    }
