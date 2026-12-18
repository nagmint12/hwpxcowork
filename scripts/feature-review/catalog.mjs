// 한 파일은 한 묶음에만 등록한다. 맨 앞 열은 빠른 대표 시험, 뒷 열은 확장 시험이다.
// 새 파일을 자동 실행하지 않는다. 실행 전 임시 서버, 가짜 AI, 입출력 범위를 확인하고 여기에 추가한다.
const groups = [];
function group(id, title, check, quick, more = '', follow = '') {
  const files = names => names.trim().split(/\s+/).filter(Boolean).map(name => {
    if (name.startsWith('@')) return 'integrations/genoffice/tests/' + name.slice(1) + '.test.mjs';
    if (name.startsWith('!')) return 'tests/' + name.slice(1) + '.mjs';
    return 'tests/' + name + '.test.mjs';
  });
  groups.push({ id, title, check, quick: files(quick), more: files(more), follow });
}

group('access', '로그인과 접근 권한', '세션 갱신·로그아웃·잘못된 토큰 제한·자가 발급', 'browser_session token_throttle', 'self_issue_token share_admin_only', 'ui_browser_session ui_self_issue ui_admin_token_notice');
group('admin', '관리자 설정과 사용량', '설정 변경 권한·사용량·크레딧·사용자별 AI 제한', 'admin_settings', 'admin_credits admin_tutorial_ai usage_report server_ai_users', 'ui_admin');
group('library', '공용·개인 문서함', '폴더 생성·이동·공유와 사용자별 문서 노출·거부', '!api_library', 'library_view', 'ui_library_layout');
group('new', '새 문서와 기본 서식', '문서 생성·이름 변경·중복 이름·기본 글꼴·스타일', '!api_newdoc', 'new_doc_style new_document_font');
group('open', '열기와 가져오기', 'HWP 변환·작업본 전송·점진 열기와 뷰어 바이트', 'hwp_import open_payload', 'progressive_api progressive_open_bridge progressive_open_scheduler viewer_bytes');
group('upload', '업로드와 첨부', '크기 한도·위장 파일·압축 파일·첨부 전문 읽기', 'upload_guard', 'upload_limits archive_attachments attachments_full_text api_file_usage mcp_attachment_views', 'ui_attach_size');
group('storage', '저장소와 이력', '버전·기록 교체·중복 저장·안전한 파일 경로와 캐시', 'store version_policy', 'store_doc_dedupe history_replace master_cache meta_cache fs_safe');
group('save', 'HWPX 저장과 내보내기', '저장한 문서를 다시 읽어 변경·메모·개체와 파일 구조 대조', 'hwpx_save_roundtrip', 'hangul_open_hang export_engine_worker export_scheduler export_worker export_compression_cache container_incremental_save native_report_batches public_export_safety', 'export_hangul');
group('pdf', 'PDF 변환과 쪽 읽기', '변환 결과·쪽 선택과 오류 처리', 'pdf_pages', 'pdf_convert');
group('engine', '문서 읽기와 편집', '문단·글자·범위의 원문 보존과 부분 읽기', 'engine', 'engine2 engine3 engine4 engine5 engine6 section_partial refmap edit_preservation');
group('caret', '캐럿과 선택', '부호 틈·마우스 끌기·중첩 칸의 편집 대상과 실행 취소', 'studio/caret_pointer_edit codes_view_caret_edit', 'caret_codes_copy caret_codes_fields caret_codes_mark_delete caret_codes_select_delete cell_wrap_caret empty_object_caret', 'ui_caret_drag ui_ime_caret');
group('editing', '찾기·바꾸기와 지우기', '본문·표·글상자 검색, 선택 삭제와 편집 명령', 'menu_parity_edit', 'h2022_edit delete_all_floating run_direct_break menu_parity_engine', 'ui_studio');
group('paragraph', '문단 나누기와 이동', '나눔·연속 편집·이동·삭제 뒤 문단 위치 보존', 'split_paragraphs', 'split_chain paragraph_delete_move paragraph_geo_memo insert_after_separate_calls');
group('clipboard', '복사와 붙여넣기', 'HTML·한글 문서모델·표·그림·링크·서식과 쪽 설정', 'clipboard hancom_board', 'cell_paste clipboard_bridge clipboard_fidelity clipboard_images clipboard_matrix clipboard_page_setup clipboard_pure_objects clipboard_shared_defs copy_objects_empty_t editor_code_paste_sync hyperlink_clipboard native_paste_format paste_format_versions viewer_copy_batch', 'clipboard_copy_ui clipboard_import_ui clipboard_hancom_ui');
group('format', '글자·문단 모양과 스타일', '범위 서식·서식 복사·스타일 반영과 저장 뒤 보존', 'formatting_engine format_brush', 'formatting_border_zero formatting_save_regression formatting_ui formatting_fingerprint_cache format_header_defs_cache format_index h2022_format menu_parity_format deferred_body_range_format header_add_item_index', 'format_brush_ui');
group('table', '표와 셀', '표 만들기·병합·정렬·행열 편집·서식·실행 취소', 'table_edit h2022_table', 'table_format_pipeline table_inline_alignment table_merge_overlap table_undo_pack', 'ui_table_keys');
group('codes', '조판 부호와 필드', '부호 보기·삽입·교체·누름틀과 참조 갱신', 'codes_view field_fill', 'codes_view_empty codes_view_fields codes_view_tac_table code_by_kind code_insert_as_update code_label_look crossref_replacement hwpctl_put_field_text menu_parity_insert', 'ui_codes');
group('page', '구역과 쪽 설정', '구역·머리말·꼬리말·쪽 번호·쪽 나눔과 본문 영역', 'sections page_break', 'page_body_controls page_number_new_section page_layout_skill page_layout_stale page_layout_stale_where structural_page_flow format_page_break');
group('toc', '차례와 번호', '차례 생성·수준·새로고침·자동 번호와 표시 문자열', 'toc numbering_display', 'toc_levels toc_quality toc_refresh automatic_number_context object_numbering', 'ui_toc');
group('objects', '그림·도형·수식과 글상자', '개체 삽입·속성 변경·채우기·글맵시와 복사', 'objects_codes', 'h2022_object menu_parity_object shapes_sync shape_picture_fill_sync textart_sync textbox_copy_scaled equation_props_sync object_conventions_real_docs');
group('caption', '캡션과 주석', '표·그림의 캡션·각주·미주 순서와 위치 보존', 'captions_notes', 'picture_caption_sync picture_caption_valign_sync caption_no_inherited_bullet edit_preservation_caption mcp_caption_create mcp_caption_position mcp_caption_view', 'ui_footnote_navigation');
group('chart', '한/글 차트', '차트 데이터·대체 문단·캡션·유형과 저장', 'native_chart', 'h2022_chart chart_fidelity chart_switch_caption mcp_v2_hidden_chart');
group('figure', '그림 생성과 교체', 'SVG와 그림 미리보기·참조·교체 결과', 'figure', 'figure_replace figure_svg preview_figure mcp_figure_preview_ref mcp_figure_read');
group('convert', '개체를 본문으로 변환', '떠 있는 개체의 글·표·순서와 안전 조건', 'objects_to_body', 'objects_to_body_layout objects_to_body_safety');
group('layout', '줄과 쪽 배치', '저장한 한/글 기준과 줄·쪽 나눔·배치 비교', 'layout_fidelity layout_pagesplit', 'layout_hangul_probes_20261111 layout_oracle layout_regression layout_reflow_prefix layout_layoutrest layout_hangul_colfill layout_hangul_contop layout_hangul_flowcompat layout_hangul_lineloop layout_hangul_order layout_hangul_pagelist layout_hangul_paint layout_hangul_paraflow layout_hangul_recordread layout_hangul_records layout_hangul_reflow asan_empty_paragraph', 'ui_layout');
group('layout-table', '표 조판', '중첩 표·칸 높이·그림·나뉜 표와 이어지는 본문', 'layout_nested_tables layout_body_table_flow', 'layout_cellcut_hangul layout_cell_host_caption layout_cell_picture_row layout_cell_span_host layout_cell_valign_host layout_table_cell_options layout_hangul_cellbreak_rows layout_hangul_cellbreak_rows2 layout_hangul_celllist layout_hangul_r5cline layout_hangul_r6cgrid layout_hangul_r7ctable layout_hangul_storedtable layout_hangul_tablefrag layout_hangul_tablerecord layout_hangul_tables layout_hangul_tables2');
group('layout-object', '개체 조판', '떠 있는 개체·캡션·글상자·저장된 배치 정보의 유효성', 'layout_float_host layout_tac_host_text', 'layout_2024_anchor_projection layout_anchor_caption layout_capside layout_caption_bullet layout_caption_line_width layout_closed_visible_frame layout_object_props layout_saved_block_frame layout_sibling_objects layout_square_physical_frame layout_square_trailing_host layout_stored_frame_ownership layout_stored_square_frame layout_hangul_floats layout_hangul_floats2 layout_hangul_objects2 layout_hangul_splithost_band layout_hangul_splithost_overflow layout_hangul_tacobj layout_hangul_tboxgrow layout_hangul_tboxlist');
group('fonts', '글꼴과 기호', '글꼴 선택·대체·HFT 폭과 글리프·리소스 정책', 'layout_fontspace_hft studio_font_fallback', 'font_b7_hft_ttf font_distribution_policy font_free_downloads font_resource_queue hft_ttf_mapping rhwp_original_font_policy layout_2024_missing_glyph studio_font_performance', 'ui_pages_fonts');
group('studio', '편집기 로딩과 응답성', '후보 엔진 격리·입력 순서·캔버스 지표와 성능 계약', 'studio_batch_fifo studio_engine_alias', 'studio_canvas_metric_scope studio_typing_performance studio_geometry_review studio_plugin_performance canvas_metrics_incremental engine_preview_isolation large_objects_speed', 'studio_plugin typing_performance');
group('live', '실시간 공동 편집', '같은 기준에서 편집·충돌·작업본 저장·떠날 때 복구', 'live_bulk_insert departure_save', '!api_live live_code_align live_code_carry live_field_span_join live_styles live_style_order formatting_collab', 'ui_collab');
group('cr', '수정본과 변경 요청', '검토 요청·의견·권한·승인·병합·닫기와 다시 열기', '!api_cr', '', 'ui_collab');
group('changes', '변경 추적', '글·개체·문단 나눔의 변경 수락과 거절', 'engine_track_breaks accept_batch', 'engine_track_objects live_track_batch header_track_tail menu_parity_review', 'ui_collab');
group('memo', '메모와 답글', '메모 추가·삭제·복사·문단 합치기 뒤 위치와 메모 정책', 'memo_count_refs !api_memo_policy', 'memo_after_objects memo_delete memo_keep_on_edit memo_line_record memo_live_merge memo_live_split memo_sync memotext live_memo_copy request_memo_empty_doc', 'ui_collab');
group('review', '검토 화면과 우클릭', '검토 동작·주석·선택한 제안·보기 방식', 'menumodel view', 'annotations proposal_place util', 'ui_proposal_place ui_applied_history');
group('proposal', '제안과 일괄 반영', '제안 묶음·순서·거절·되돌리기·재개와 기록', 'proposal_bundle apply_order', '!api_resolve proposal_format_echo propose_delete resolve_fifo request_undo_all ai_auto_apply', 'ui_insert_order');
group('chat', '대화와 작업 상태', '대화 생성·삭제·진행·질문과 답변 후 재개', 'chat request_wait', 'chat_builtin_delete request_activity request_recovery mcp_clarification final_review', 'ui_chat ui_activity ui_request_question');
group('queue', '에이전트와 대기열', '요청 선점·세션·시간 만료·복구와 통지', 'queue', '!api_agents mcp_events mcp_sessions automation_status');
group('mcp', 'MCP v3 작업', '도구 목록·맡기·읽기·고치기·완료와 원자적 처리', 'mcp_v3_tsv mcp_v2_flow', 'mcp_v3_clients mcp_v3_defaults mcp_v3_only mcp_v2_atomic mcp_v2_finish_hints mcp_create_document mcp_size_admin mcp_chatgpt mcp_read_tail document_read_paging instruction_structure agent_errors_rules');
group('mcp-table', 'MCP v3 표와 개체', 'TSV·칸 안의 표와 개체·수정 순서와 조판 부호', 'mcp_v3_nested_tables', 'mcp_v3_cell_objects mcp_v2_cell_paragraphs mcp_table_v3 mcp_table_edit_order mcp_codes mcp_object_conventions');
group('preview', '미리 보기와 적용 검사', '사본 편집·여러 쪽 미리 보기·적용 전후 대조', 'mcp_dry_run_commit mcp_preview_pages', 'mcp_apply_check mcp_preview dry_run_reuse page_estimate edit_verify edit_verify_layout edit_metrics_claim edit_workspace');
group('ai-format', 'AI 서식 작업과 점검', '서식 요청·묶음·표준 서식·쪽 채우기와 줄이기', 'mcp_format_check tighten_pages', 'format_fit_review format_placement_check format_requests format_skeleton_lines format_tail_page formatting_ai mcp_format_bundle mcp_format_stage1 mcp_format_work mcp_v2_restyle mcp_v2_style_properties standard_guide_objects standard_reference_style standard_restyle standard_table_cell_style tighten_sparse_fix full_report_workflow');
group('agency', '기관 서식 학습과 관리', '기능 설정·예시 학습·판 고정·저장 권한과 리소스', 'agency_core agency_pin_access', 'agency_app_default agency_off agency_profile agency_skill_assign agency_skill_counts agency_skill_draft agency_skill_limit agency_skill_scenes agency_skill_shape_notes agency_eval_fix_skill agency_ui skill_refs_brief skill_versions_refs');
group('agency-style', '기관 서식의 모양과 역할', '같은 모양의 역할 구분·빈 줄·간격·문장과 스타일', 'agency_same_look_roles agency_role_styles', 'agency_blank_size agency_blank_style agency_borrow agency_dates agency_look agency_native_styles agency_outline agency_role_section agency_role_shapes agency_sentences agency_spacing agency_styles_import agency_style_apply agency_writing_roles');
group('agency-fill', '문서 틀과 채우기', '예시 범위 복제·뼈대·누름틀·매크로와 쪽 구성', 'agency_frame agency_fill_ops', 'agency_engine2 agency_eval_fix_engine agency_eval_fix_mcp agency_excerpt_slots agency_field_span agency_fill_lines agency_fill_shape agency_fixes_review agency_flex agency_longform_ops agency_macros agency_macros2 agency_native_slots agency_order agency_page_fill agency_page_macros agency_page_parts agency_perf_quality agency_skeleton agency_skeleton_lead_slot agency_skeleton_slots agency_table_macro_slots fill_stage_memo mcp_insert_document');
group('diagram', '도식 표와 예시 그림', '도식 읽기·빈 줄·칸 안 도식 표 생성과 그림 복제', 'agency_diagram_table', 'agency_chart_replay agency_images agency_look_pictures agency_metafile_pictures');
group('ai', 'AI 제공자와 API', '가짜 응답으로 스트림·도구 호출·중단·결과 처리', 'ai_providers api_mcp_v2', 'ai_debug api_agent api_lean_formatting api_messages_stream api_parallel_tools api_tool_providers api_truncated_tool_call api_web_search');
group('personal-ai', '개인 AI와 작업 지침', '개인 키 저장·개인 지침·연결 화면과 인증 흐름', 'personal_ai', 'personal_ai_panel personal_chatgpt_flow personal_instructions local_chatgpt anthropic_workspace');
group('runner', '실행기와 자동 처리', '모의 CLI·요청 실행·모델 선택·출력과 패키지', 'ai_worker worker_contract', 'ai_run ai_run_panel claude_cli_ai claude_worker_launcher codex_ai codex_agent_launcher codex_model_selection google_cli_ai runner_output_slim worker_cli worker_package');
group('web-file', '웹 파일과 작업 파일', '가짜 응답으로 파일 형식 판별·다운로드·저장과 접근 제어', 'web_fetch_toggle_sniff work_files', 'runner_web_file web_file_page web_file_save web_page_script_buttons');
group('connect', '연결과 OAuth', '연결 주소·인증·세션·터널 설정과 이벤트', 'oauth connections', 'connections_api connections_ui quick_tunnel');
group('drive', '두레이와 Google Drive', '가짜 드라이브에서 목록·권한·개정·저장 충돌', 'drive_api google_drive_api', 'drive_library drive_explorer desktop_google_drive', 'ui_google_drive ui_desktop_google_drive');
group('local', '개인용과 로컬 폴더', '허용 폴더·문서 열기·저장·닫기·Office 파일', 'local_folders local_editor_files', 'local_folders_office local_editor_close personal_app', 'ui_local local_editor_electron');
group('office', 'Office 문서와 공동 검토', 'DOCX·PPTX·XLSX 새 문서·읽기·병합·제안·앱 연결', '@office-new @office-service', '@bridge @office-apps @office-files @office-fonts @office-merge-create @office-object-workflow @office-text-files @server-office office_theme', 'ui_office_app ui_office_files ui_office_file_menu');
group('office-ai', 'Office AI와 첨부', 'Office 문서별 대화·첨부 보기·작업 대상·인용', '@office-target-cite', '@office-attach-run @office-attachments-mcp @office-chat @office-format-sources @office-web-file', 'ui_office_target');
group('slides', '발표 자료 서식', 'PPTX 서식 학습과 예시의 내용 채우기', '@pptx-agency-fill', '@pptx-agency');
group('sheets', '스프레드시트', '셀 참조 추적과 피벗 생성·편집', '@xlsx-refs @xlsx-pivot');
group('mobile', '모바일과 터치', '터치 선택·입력·보기 설정과 Android 저장 계약', 'mobile_input touch_selection', 'mobile_settings android_local_save');
group('tutorial', '튜토리얼 안내와 모듈', '모듈별 AI 계약·단계 구성·진입·연습 문서와 예시 격리', 'tutorial_ai_contract tutorial_modules_runtime', 'tutorial tutorial_advanced tutorial_ai_work tutorial_api_only tutorial_apply_review tutorial_chatgpt_events tutorial_clipboard_media tutorial_definition tutorial_definition_api tutorial_entry tutorial_example_input tutorial_example_isolation tutorial_folder_names tutorial_guides tutorial_report_examples tutorial_samples tutorial_sessions tutorial_shared_ai_gate tutorial_step_definition tutorial_step_runtime tutorial_tracked tutorial_tracking_integration tutorial_tracking_users tutorial_ux_and_modules', 'tutorial_tracking_hangul');
group('tutorial-flow', '튜토리얼 진행과 복구', '단계 이동·진행 저장·중단과 복원·모션', 'tutorial_progress tutorial_recovery', 'tutorial_all_motion tutorial_backgrounds tutorial_custom_recovery tutorial_free_flow tutorial_interaction tutorial_layout tutorial_motion tutorial_navigation tutorial_recovery_adversarial tutorial_recovery_ui tutorial_restore_barrier tutorial_resume_entry login_tutorial_hint motion_themes');
group('help', '시작 안내와 도움말', '첫 화면·도움말·설명서·예제 문서와 초기화', 'onboarding manual', 'intro manual_seed example_seed demo_reset', 'ui_help ui_help_dialog');
group('desktop', '데스크톱 앱', '개인 설정·권한·초기화·업데이트·stdio 연결', 'desktop_personal', 'desktop_patch desktop_permissions desktop_reset desktop_stdio desktop_windows work_env');
group('install', '설치와 배포 파일', '설치 도우미·다운로드·패키지와 운영체제별 준비 조건', 'windows_setup macos_compat', 'guided_setup installer_park installer_warm macos_release_readiness macos_universal macos_worker_install package_portable release_downloads windows_offline_fast');
group('pages', '웹 게시판과 내려받기', '정적 호스트·개인용 안내와 내려받기 경로', 'pages_host', 'pages_downloads', 'ui_pages_host ui_pages_personal');
group('runtime', '서버 안정성과 진단', '재시작·오류 처리·로그·압축과 개인정보 보호', 'server_stability json_compress', 'bundle_server client_log restart_runtime static_compress telemetry');

export const catalog = groups;
export const testDirs = ['tests', 'tests/studio', 'integrations/genoffice/tests'];
