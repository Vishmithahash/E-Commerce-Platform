
import pytest
from starlette.testclient import TestClient
from sqlalchemy.orm.session import Session
from app.components.c1_tool_call_correctness.services.config_service import create_project_config
from app.components.c1_tool_call_correctness.services.seed_service import get_nexacart_refund_example_config
from app.components.c2_state_aware_workflow.models.orm_models import C2ModelRepository
from app.components.c2_state_aware_workflow.services.model_validation_service import ModelValidationService
from app.components.c2_state_aware_workflow.services.seed_service import build_synthetic_refund_efsm
from app.components.c3_robustness_recovery.models.database import C3CaseModel, C3SuiteModel
from app.components.c4_policy_governance.models.db_models import C4ContractModel
from app.shared.integration.contracts import IntegrationPlanStatus
from tests.conftest import auth_headers, make_project, make_user

def test_debug(test_client, db_session):
    alice = make_user(db_session, "Alice", "alice@example.com")
    project_id = "proj-full-integration"
    make_project(db_session, project_id, "Full Integration Proj", alice.id)
    headers = auth_headers(alice)
    c1_cfg_create = get_nexacart_refund_example_config()
    c1_config_model = create_project_config(db_session, project_id, c1_cfg_create)
    repo = C2ModelRepository(db_session)
    efsm = build_synthetic_refund_efsm()
    efsm = efsm.model_copy(update={"project_id": project_id})
    repo.create_draft_model(project_id, efsm)
    val_service = ModelValidationService(db_session)
    val_service.validate_model_record(project_id, efsm.model_id, efsm.version)
    repo.approve_model(project_id, efsm.model_id, efsm.version, "reviewer", "basis")
    c3_suite = C3SuiteModel(
        suite_id="suite-c3-demo-01", suite_digest="a"*64, project_id=project_id,
        task_id="task", tool_id="tool", domain="d", schema_version="2026.1",
        generator_version="1.0.0", total_cases=1, policy_snapshot={},
        adapter_manifest_snapshot={}, task_fixture_metadata_snapshot={},
        recovery_contract_snapshot={}, suite_snapshot={}
    )
    db_session.add(c3_suite)
    c4_contract = C4ContractModel(
        project_id=project_id, contract_id="contract-c4-refund", version=1,
        lifecycle_state="APPROVED", content_hash="d"*64
    )
    db_session.add(c4_contract)
    db_session.commit()
    plan_payload = {
        "name": "Full End-to-End Test Plan",
        "c1_reference": {"project_id": project_id, "config_id": c1_config_model.id, "config_version": c1_config_model.version},
        "c2_reference": {"project_id": project_id, "model_id": efsm.model_id, "model_version": efsm.version},
        "c3_reference": {"project_id": project_id, "suite_id": "suite-c3-demo-01", "suite_digest": "a"*64},
        "c4_reference": {"project_id": project_id, "contract_id": "contract-c4-refund", "contract_version": 1},
    }
    resp = test_client.post(f"/api/v1/projects/{project_id}/integration/plans", json=plan_payload, headers=headers)
    print("STATUS:", resp.status_code)
    print("DATA:", resp.json())
