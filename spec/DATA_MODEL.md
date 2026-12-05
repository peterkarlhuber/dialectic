# Logical data model
Use migrations, UUID/ULID opaque IDs, UTC timestamps, version integer, FK and unique constraints; SQLite WAL single writer. Explicit schema proposed, implement and test migrations:
discussion(id,title,profile,state,version,epoch,parent_id nullable,archived_at,created_at,updated_at,completed_rounds,next_role,active_ms,brief_version,config_version)
brief(discussion_id,version,original_prompt,objective,language,constraints,author,created_at) immutable
config(discussion_id,version,json,created_at,actor) immutable; includes provider model effort prompts hashes modes tool permissions caps reserve
agent_session(id,discussion_id,epoch,role,provider,native_ref,workspace_id,capability_snapshot,continuity)
turn(id,discussion_id,epoch,round,role,kind,status,session_id,started_at,ended_at,output,metadata_json,context_hash,error); unique terminal completion per epoch/round/role/kind
event(discussion_id,seq,turn_id,kind,actor,ts,payload_json,redacted); PK(discussion_id,seq)
job(id,discussion_id,kind,state,claim_id,deadline,attempt,watermark,idempotency_key,error); unique key
intervention(id,discussion_id,revision,target,kind,text,ref_json,manifest_id,timing,status,created_at,revises_id)
delivery(intervention_id,role,turn_id,state,claimed_at,delivered_at); unique intervention/role
file_blob(hash,storage_id,bytes,mime); artifact(id,discussion_id,turn_id,role,name,version,parent_version,blob_hash,visibility,kind,created_at); immutable version
source(id,discussion_id,url,title,author,access_state,claim_check_state,retrieval_event_id,metadata_json)
notebook_version(id,discussion_id,version,through_seq,json,created_at,observer_turn_id); immutable unique version, watermark monotonic
knowledge_item(id,discussion_id,type,created_seq); knowledge_revision(item_id,revision,notebook_version_id,title,body,evidence_status,lifecycle,positions_json,refs_json,reason)
pin(discussion_id,item_id); tag, discussion_tag; preferences(key,json)
report(id,discussion_id,epoch,version,status,watermark,draft_hash,markdown,summary,meta_json,created_at)
review_finding(id,report_id,reviewer,code,severity,refs_json,description,recommendation,disposition)
branch(child_id,parent_id nullable,parent_original_id,origin_type,origin_id,origin_revision,snapshot_hash,manifest_id,created_at)
manifest(id,discussion_id,json,sha256); export_job(id,discussion_id,report_id,manifest_id,status,storage_id)
FTS5 content indexes brief, message, knowledge, report; update transactionally and delete indexes on deletion. Preserve branch-owned snapshot copies and origin IDs if parent removed. Store files by content hash, verify refs/containment, transactional staging+rename then DB commit; garbage collect only unreferenced blobs with lock. Never store provider secrets in this DB. Backup via SQLite consistent snapshot + referenced file manifest under coordinated read/GC lock; restore to staging, checksum/schema validation then explicit swap while stopped.
