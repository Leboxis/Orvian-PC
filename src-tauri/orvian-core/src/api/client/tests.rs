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

    #[tokio::test]
    async fn test_authed_at_rejects_dirty_upload_origins_and_canonicalizes() {
        let client = KDriveClient::new(
            "https://api.infomaniak.com".into(),
            Some("tok-123".into()),
        )
        .unwrap();

        for bad in [
            "https://user:pass@upload.infomaniak.com",
            "https://user@upload.infomaniak.com",
            "https://:pass@upload.infomaniak.com",
            "https://upload.infomaniak.com/evil",
            "https://upload.infomaniak.com/evil/",
            "https://upload.infomaniak.com?foo=bar",
            "https://upload.infomaniak.com?",
            "https://upload.infomaniak.com#frag",
            "https://upload.infomaniak.com#",
            "https://upload.infomaniak.com/path?a=1#b",
            "http://upload.infomaniak.com",
            "https://upload.infomaniak.com.evil.com",
        ] {
            let res = client.authed_at(Method::POST, Some(bad), "/3/drive/1/upload");
            assert!(
                res.is_err(),
                "expected upload origin {bad:?} to be rejected"
            );
        }

        let req = client
            .authed_at(
                Method::POST,
                Some("https://UPLOAD.INFOMANIAK.COM/"),
                "/3/drive/1/upload",
            )
            .unwrap()
            .build()
            .unwrap();
        assert_eq!(
            req.url().as_str(),
            "https://upload.infomaniak.com/3/drive/1/upload"
        );

        let req_port = client
            .authed_at(
                Method::POST,
                Some("https://upload.infomaniak.ch:8443/"),
                "/3/drive/1/upload",
            )
            .unwrap()
            .build()
            .unwrap();
        assert_eq!(
            req_port.url().as_str(),
            "https://upload.infomaniak.ch:8443/3/drive/1/upload"
        );
    }

    #[tokio::test]
    async fn test_subsequent_page_does_not_report_complete_total_count() {
        use wiremock::matchers::query_param;

        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/1/files"))
            .and(query_param("cursor", "page2-cur"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": [{ "id": 20, "name": "last.txt", "type": "file" }],
                "has_more": false
            })))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/1/files"))
            .and(wiremock::matchers::query_param_is_missing("cursor"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": [
                    { "id": 10, "name": "a.txt", "type": "file" },
                    { "id": 11, "name": "b.txt", "type": "file" }
                ],
                "has_more": false
            })))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/favorites"))
            .and(query_param("cursor", "fav-p2"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": [{ "id": 30, "name": "fav-last.txt", "type": "file" }],
                "has_more": false
            })))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/search"))
            .and(query_param("cursor", "search-p2"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": [{ "id": 40, "name": "hit-last.txt", "type": "file" }],
                "has_more": false
            })))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok-123".into())).unwrap();

        let p1 = client
            .list_directory(1, None, 100, "default", "asc")
            .await
            .unwrap();
        assert_eq!(p1.total_count, Some(2));
        assert_eq!(p1.total_complete, Some(true));

        let p2 = client
            .list_directory(1, Some("page2-cur"), 100, "default", "asc")
            .await
            .unwrap();
        assert_eq!(p2.total_count, None);
        assert_eq!(p2.total_complete, None);

        let fav_p2 = client
            .list_special("files/favorites", Some("fav-p2"), 100, None, None)
            .await
            .unwrap();
        assert_eq!(fav_p2.total_count, None);
        assert_eq!(fav_p2.total_complete, None);

        let search_p2 = client
            .search_files("hit", None, Some("search-p2"), 100, None, None, None, None, None)
            .await
            .unwrap();
        assert_eq!(search_p2.total_count, None);
        assert_eq!(search_p2.total_complete, None);
    }

    fn make_file_item(id: u64, name: &str) -> FileItem {
        FileItem {
            id,
            name: name.to_string(),
            sorted_name: None,
            path: None,
            kind: "file".to_string(),
            parent_id: Some(1),
            size: Some(100),
            added_at: None,
            created_at: None,
            last_modified_at: None,
            has_thumbnail: false,
            supported_by: Vec::new(),
            mime_type: Some("text/plain".to_string()),
            extension_type: None,
            is_favorite: false,
            color: None,
            categories: Vec::new(),
            etag: None,
            hash: None,
        }
    }

    fn drive_query(dir_id: u64) -> ViewIndexQuery {
        ViewIndexQuery {
            view: "drive".to_string(),
            dir_id: Some(dir_id),
            category_id: None,
            category_ids: None,
            query: None,
            search_scope: None,
            types: None,
            extensions: None,
        }
    }

    async fn wait_for_requests(server: &MockServer, path_substr: &str, expected: usize) {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        loop {
            let count = server
                .received_requests()
                .await
                .unwrap_or_default()
                .iter()
                .filter(|r| r.url.path().contains(path_substr))
                .count();
            if count >= expected {
                return;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "timed out waiting for {expected} requests matching {path_substr} (got {count})"
            );
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    #[tokio::test]
    async fn test_bug_2_1_list_recent_files_does_not_drop_files_in_batch() {
        let server = MockServer::start().await;
        let entries: Vec<serde_json::Value> = (1..=30u64)
            .map(|id| {
                serde_json::json!({
                    "created_at": 1_700_000_000 + id as i64,
                    "file": { "id": id, "name": format!("f{id}.txt"), "type": "file" }
                })
            })
            .collect();

        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/activities"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": entries,
                "has_more": false
            })))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok".into())).unwrap();
        let page = client.list_recent_files(None, 24).await.unwrap();
        assert_eq!(
            page.files.len(),
            30,
            "all valid files returned in the consumed batch must be preserved when has_more=false"
        );
    }

    #[tokio::test]
    async fn test_bug_2_5_invalidate_clears_inflight_and_blocks_stale_broadcast() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/1/files"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_delay(Duration::from_millis(250))
                    .set_body_json(serde_json::json!({
                        "result": "success",
                        "data": [{ "id": 1, "name": "stale.txt", "type": "file" }],
                        "has_more": false
                    })),
            )
            .up_to_n_times(1)
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/1/files"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": [{ "id": 2, "name": "fresh.txt", "type": "file" }],
                "has_more": false
            })))
            .mount(&server)
            .await;

        let client = Arc::new(KDriveClient::new(server.uri(), Some("tok".into())).unwrap());
        let q = drive_query(1);

        let c1 = Arc::clone(&client);
        let q1 = q.clone();
        let leader = tokio::spawn(async move { c1.ensure_view_index(&q1, None, false).await });
        wait_for_requests(&server, "/files/1/files", 1).await;

        let cw = Arc::clone(&client);
        let qw = q.clone();
        let waiter = tokio::spawn(async move { cw.ensure_view_index(&qw, None, false).await });
        // Give waiter a moment to subscribe to leader's watch channel.
        tokio::time::sleep(Duration::from_millis(25)).await;

        client.invalidate_shuffle_cache();

        let (post_inv, _, _) = client.ensure_view_index(&q, None, false).await.unwrap();
        assert_eq!(
            post_inv[0].id, 2,
            "caller after invalidate_shuffle_cache must not join stale inflight leader"
        );

        let (waiter_items, _, _) = waiter.await.unwrap().unwrap();
        assert_eq!(
            waiter_items[0].id, 2,
            "waiter subscribed before invalidate must not receive stale broadcast"
        );

        let _ = leader.await.unwrap();
        let (cached, _) = client
            .get_cached_view_index(&q.cache_key())
            .expect("fresh entry must remain cached after stale leader completes");
        assert_eq!(cached[0].id, 2);
    }

    #[tokio::test]
    async fn test_bug_3_20a_force_refresh_old_leader_does_not_overwrite_cache() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/1/files"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_delay(Duration::from_millis(250))
                    .set_body_json(serde_json::json!({
                        "result": "success",
                        "data": [{ "id": 1, "name": "old.txt", "type": "file" }],
                        "has_more": false
                    })),
            )
            .up_to_n_times(1)
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/1/files"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": [{ "id": 2, "name": "new.txt", "type": "file" }],
                "has_more": false
            })))
            .mount(&server)
            .await;

        let client = Arc::new(KDriveClient::new(server.uri(), Some("tok".into())).unwrap());
        let q = drive_query(1);

        let c1 = Arc::clone(&client);
        let q1 = q.clone();
        let old_leader = tokio::spawn(async move { c1.ensure_view_index(&q1, None, false).await });
        wait_for_requests(&server, "/files/1/files", 1).await;

        let (new_items, _, _) = client.ensure_view_index(&q, None, true).await.unwrap();
        assert_eq!(new_items[0].id, 2);

        let _ = old_leader.await.unwrap();
        let (cached, _) = client
            .get_cached_view_index(&q.cache_key())
            .expect("cache should contain the newer force_refresh result");
        assert_eq!(
            cached[0].id, 2,
            "older leader finishing after force_refresh must not overwrite newer cache entry"
        );
    }

    #[tokio::test]
    async fn test_bug_3_20a_force_refresh_old_leader_drop_does_not_evict_new_leader() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/1/files"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_delay(Duration::from_millis(80))
                    .set_body_json(serde_json::json!({
                        "result": "success",
                        "data": [{ "id": 1, "name": "old.txt", "type": "file" }],
                        "has_more": false
                    })),
            )
            .up_to_n_times(1)
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/1/files"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_delay(Duration::from_millis(260))
                    .set_body_json(serde_json::json!({
                        "result": "success",
                        "data": [{ "id": 2, "name": "new.txt", "type": "file" }],
                        "has_more": false
                    })),
            )
            .mount(&server)
            .await;

        let client = Arc::new(KDriveClient::new(server.uri(), Some("tok".into())).unwrap());
        let q = drive_query(1);

        let c1 = Arc::clone(&client);
        let q1 = q.clone();
        let old_leader = tokio::spawn(async move { c1.ensure_view_index(&q1, None, false).await });
        wait_for_requests(&server, "/files/1/files", 1).await;

        let c2 = Arc::clone(&client);
        let q2 = q.clone();
        let new_leader = tokio::spawn(async move { c2.ensure_view_index(&q2, None, true).await });
        wait_for_requests(&server, "/files/1/files", 2).await;

        // Wait for old leader to finish while new leader is still in flight.
        let _ = old_leader.await.unwrap();

        let (follower_items, _, _) = client.ensure_view_index(&q, None, false).await.unwrap();
        let (new_items, _, _) = new_leader.await.unwrap().unwrap();
        assert_eq!(new_items[0].id, 2);
        assert_eq!(follower_items[0].id, 2);

        let hits = server
            .received_requests()
            .await
            .unwrap_or_default()
            .iter()
            .filter(|r| r.url.path().contains("/files/1/files"))
            .count();
        assert_eq!(
            hits, 2,
            "old leader guard drop must not evict new force_refresh leader from inflight map"
        );
    }

    #[tokio::test]
    async fn test_bug_3_20b_cancelled_leader_reelects_single_leader() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/1/files"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_delay(Duration::from_millis(150))
                    .set_body_json(serde_json::json!({
                        "result": "success",
                        "data": [{ "id": 42, "name": "ok.txt", "type": "file" }],
                        "has_more": false
                    })),
            )
            .mount(&server)
            .await;

        let client = Arc::new(KDriveClient::new(server.uri(), Some("tok".into())).unwrap());
        let q = drive_query(1);

        let c_leader = Arc::clone(&client);
        let q_leader = q.clone();
        let leader = tokio::spawn(async move { c_leader.ensure_view_index(&q_leader, None, false).await });
        wait_for_requests(&server, "/files/1/files", 1).await;

        let mut waiters = Vec::new();
        for _ in 0..5 {
            let cw = Arc::clone(&client);
            let qw = q.clone();
            waiters.push(tokio::spawn(async move {
                cw.ensure_view_index(&qw, None, false).await
            }));
        }
        tokio::time::sleep(Duration::from_millis(25)).await;

        leader.abort();
        let _ = leader.await;

        for w in waiters {
            let (items, _, _) = w.await.unwrap().unwrap();
            assert_eq!(items[0].id, 42);
        }

        let hits = server
            .received_requests()
            .await
            .unwrap_or_default()
            .iter()
            .filter(|r| r.url.path().contains("/files/1/files"))
            .count();
        assert_eq!(
            hits, 2,
            "after leader cancellation, waiters must re-arbitrate a single replacement leader (1 cancelled + 1 replacement = 2)"
        );
    }

    #[tokio::test]
    async fn test_bug_3_1_invalidation_after_success_and_on_categories_and_cancel() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/2/drive/871043/files/10/rename"))
            .respond_with(ResponseTemplate::new(500).set_body_json(serde_json::json!({
                "result": "error",
                "error": { "code": "server_error", "description": "boom" }
            })))
            .up_to_n_times(1)
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/2/drive/871043/files/10/rename"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": {}
            })))
            .mount(&server)
            .await;
        Mock::given(method("DELETE"))
            .and(path("/2/drive/871043/files/10"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_delay(Duration::from_millis(120))
                    .set_body_json(serde_json::json!({ "result": "success", "data": {} })),
            )
            .mount(&server)
            .await;
        Mock::given(method("DELETE"))
            .and(path("/2/drive/871043/trash"))
            .respond_with(ResponseTemplate::new(500).set_body_json(serde_json::json!({
                "result": "error",
                "error": { "code": "server_error", "description": "boom" }
            })))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/3/drive/871043/upload"))
            .respond_with(ResponseTemplate::new(500).set_body_json(serde_json::json!({
                "result": "error",
                "error": { "code": "server_error", "description": "boom" }
            })))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/3/drive/871043/upload/session/sess-empty/finish"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": { "token": "sess-empty", "result": false, "file": null }
            })))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/2/drive/871043/categories"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": { "id": 7, "name": "Work" }
            })))
            .mount(&server)
            .await;
        Mock::given(method("PUT"))
            .and(path("/2/drive/871043/categories/7"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": { "id": 7, "name": "Personal" }
            })))
            .mount(&server)
            .await;
        Mock::given(method("DELETE"))
            .and(path("/2/drive/871043/categories/7"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": true
            })))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/2/drive/871043/cancel"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": true
            })))
            .mount(&server)
            .await;

        let client = Arc::new(KDriveClient::new(server.uri(), Some("tok".into())).unwrap());
        let seed_cache = |c: &KDriveClient| {
            c.seed_view_index("drive:1", vec![make_file_item(10, "a.txt")], true);
        };

        // Failed requests must not invalidate the cache.
        seed_cache(&client);
        assert!(client.rename_file(10, "b.txt").await.is_err());
        assert!(
            client.get_cached_view_index("drive:1").is_some(),
            "failed rename_file must not invalidate view_index_cache"
        );

        assert!(client.empty_trash().await.is_err());
        assert!(
            client.get_cached_view_index("drive:1").is_some(),
            "failed empty_trash must not invalidate view_index_cache"
        );

        assert!(client.update_text_file(10, b"hi").await.is_err());
        assert!(
            client.get_cached_view_index("drive:1").is_some(),
            "failed update_text_file must not invalidate view_index_cache"
        );

        assert!(
            client
                .finish_upload_session(None, "sess-empty", 1_700_000_000)
                .await
                .is_err()
        );
        assert!(
            client.get_cached_view_index("drive:1").is_some(),
            "finish_upload_session returning no file must not invalidate view_index_cache"
        );

        // Successful mutation must invalidate AFTER HTTP finishes, not before.
        let c_trash = Arc::clone(&client);
        let trash_task = tokio::spawn(async move { c_trash.trash_file(10).await });
        wait_for_requests(&server, "/files/10", 1).await;
        assert!(
            client.get_cached_view_index("drive:1").is_some(),
            "cache must remain valid while trash_file HTTP request is still in flight"
        );
        trash_task.await.unwrap().unwrap();
        assert!(
            client.get_cached_view_index("drive:1").is_none(),
            "cache must be invalidated after trash_file succeeds"
        );

        // Successful rename invalidates.
        seed_cache(&client);
        client.rename_file(10, "b.txt").await.unwrap();
        assert!(client.get_cached_view_index("drive:1").is_none());

        // Category mutations and cancel_actions invalidate.
        seed_cache(&client);
        client.create_category("Work", "#fff").await.unwrap();
        assert!(
            client.get_cached_view_index("drive:1").is_none(),
            "create_category must invalidate view_index_cache"
        );

        seed_cache(&client);
        client.update_category(7, "Personal", None).await.unwrap();
        assert!(
            client.get_cached_view_index("drive:1").is_none(),
            "update_category must invalidate view_index_cache"
        );

        seed_cache(&client);
        client.delete_category(7).await.unwrap();
        assert!(
            client.get_cached_view_index("drive:1").is_none(),
            "delete_category must invalidate view_index_cache"
        );

        seed_cache(&client);
        client.cancel_actions(&["c-1".to_string()]).await.unwrap();
        assert!(
            client.get_cached_view_index("drive:1").is_none(),
            "cancel_actions must invalidate view_index_cache"
        );
    }

    #[tokio::test]
    async fn test_view_index_continues_when_duplicate_page_has_new_cursor() {
        let server = MockServer::start().await;
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let calls_ref = calls.clone();
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/1/files"))
            .respond_with(move |_req: &wiremock::Request| {
                let call = calls_ref.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                match call {
                    0 => ResponseTemplate::new(200).set_body_json(serde_json::json!({
                        "result": "success",
                        "data": [{ "id": 1, "name": "a.txt", "type": "file" }],
                        "cursor": "c2",
                        "has_more": true
                    })),
                    1 => ResponseTemplate::new(200).set_body_json(serde_json::json!({
                        "result": "success",
                        "data": [{ "id": 1, "name": "a.txt", "type": "file" }],
                        "cursor": "c3",
                        "has_more": true
                    })),
                    _ => ResponseTemplate::new(200).set_body_json(serde_json::json!({
                        "result": "success",
                        "data": [{ "id": 2, "name": "b.txt", "type": "file" }],
                        "has_more": false
                    })),
                }
            })
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok".into())).unwrap();
        let (items, complete, _) = client
            .ensure_view_index(&drive_query(1), None, false)
            .await
            .unwrap();

        assert!(complete);
        assert_eq!(items.iter().map(|item| item.id).collect::<Vec<_>>(), vec![1, 2]);
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 3);
    }

    #[tokio::test]
    async fn test_view_index_is_incomplete_when_api_omits_next_cursor() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/1/files"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": [{ "id": 1, "name": "a.txt", "type": "file" }],
                "has_more": true
            })))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok".into())).unwrap();
        let (_, complete, _) = client
            .ensure_view_index(&drive_query(1), None, false)
            .await
            .unwrap();

        assert!(!complete, "has_more=true without a cursor must not mark the index complete");
    }

    #[tokio::test]
    async fn test_view_index_seed_without_cursor_is_not_complete() {
        let server = MockServer::start().await;
        let client = KDriveClient::new(server.uri(), Some("tok".into())).unwrap();
        let seed = vec![make_file_item(1, "a.txt")];

        let (items, complete, _) = client
            .ensure_view_index(&drive_query(1), Some((seed, None)), false)
            .await
            .unwrap();

        assert_eq!(items.len(), 1);
        assert!(!complete, "a seed used for continuation without a cursor is incomplete");
        assert!(server.received_requests().await.unwrap_or_default().is_empty());
    }

    #[tokio::test]
    async fn test_view_index_stops_incomplete_on_repeated_non_null_cursor() {
        let server = MockServer::start().await;
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let calls_ref = calls.clone();
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/1/files"))
            .respond_with(move |_req: &wiremock::Request| {
                calls_ref.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                ResponseTemplate::new(200).set_body_json(serde_json::json!({
                    "result": "success",
                    "data": [{ "id": 1, "name": "a.txt", "type": "file" }],
                    "cursor": "repeat",
                    "has_more": true
                }))
            })
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok".into())).unwrap();
        let (items, complete, _) = client
            .ensure_view_index(&drive_query(1), None, false)
            .await
            .unwrap();

        assert_eq!(items.len(), 1);
        assert!(!complete);
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 2);
    }

    #[test]
    fn test_is_media_file_ignores_extensionless_media_names() {
        let make = |name: &str, kind: &str| FileItem {
            id: 1,
            name: name.to_string(),
            sorted_name: None,
            path: None,
            kind: kind.to_string(),
            parent_id: Some(1),
            size: Some(10),
            added_at: None,
            created_at: None,
            last_modified_at: None,
            has_thumbnail: false,
            supported_by: vec![],
            mime_type: None,
            extension_type: None,
            is_favorite: false,
            color: None,
            categories: vec![],
            etag: None,
            hash: None,
        };

        for name in ["png", "jpg", "jpeg", "mp4", "ts", "MP3", "wav"] {
            assert!(
                !is_media_file(&make(name, "file")),
                "extensionless file {name:?} must not be classified as media"
            );
        }
        assert!(is_media_file(&make("photo.png", "file")));
        assert!(is_media_file(&make("clip.ts", "file")));
        assert!(is_media_file(&make("song.MP3", "file")));
        assert!(!is_media_file(&make("folder.png", "dir")));
    }
