import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from app.config import _load_dotenv, validate_security_config


class TestConfigEnvCascade(unittest.TestCase):
    def setUp(self):
        self.orig_env = dict(os.environ)

    def tearDown(self):
        os.environ.clear()
        os.environ.update(self.orig_env)

    def test_load_dotenv_from_data_dir(self):
        with tempfile.TemporaryDirectory() as tmp_data_dir:
            env_file = Path(tmp_data_dir) / ".env"
            env_file.write_text(
                "COMIC_SHELF_SECRET=secret_from_data_dir\n"
                "COMIC_SHELF_PORT=9090\n"
                "# Commented line\n"
                "EMPTY_VAL=\n"
                'QUOTED_VAL="hello_world"\n',
                encoding="utf-8",
            )
            # Ensure keys not already present in environment
            os.environ.pop("COMIC_SHELF_SECRET", None)
            os.environ.pop("COMIC_SHELF_PORT", None)
            os.environ.pop("QUOTED_VAL", None)

            with patch.dict(os.environ, {"COMIC_SHELF_DATA": tmp_data_dir}):
                _load_dotenv()
                self.assertEqual(os.environ.get("COMIC_SHELF_SECRET"), "secret_from_data_dir")
                self.assertEqual(os.environ.get("COMIC_SHELF_PORT"), "9090")
                self.assertEqual(os.environ.get("QUOTED_VAL"), "hello_world")

    def test_system_env_takes_precedence_over_dotenv(self):
        with tempfile.TemporaryDirectory() as tmp_data_dir:
            env_file = Path(tmp_data_dir) / ".env"
            env_file.write_text("COMIC_SHELF_SECRET=from_file\n", encoding="utf-8")

            with patch.dict(
                os.environ,
                {
                    "COMIC_SHELF_DATA": tmp_data_dir,
                    "COMIC_SHELF_SECRET": "system_level_secret",
                },
            ):
                _load_dotenv()
                self.assertEqual(os.environ.get("COMIC_SHELF_SECRET"), "system_level_secret")

    def test_root_dotenv_takes_precedence_over_data_dir_dotenv(self):
        with tempfile.TemporaryDirectory() as tmp_root_dir, tempfile.TemporaryDirectory() as tmp_data_dir:
            root_env = Path(tmp_root_dir) / ".env"
            root_env.write_text(
                "COMIC_SHELF_SECRET=root_secret\nCOMIC_SHELF_PORT=8888\n",
                encoding="utf-8",
            )
            data_env = Path(tmp_data_dir) / ".env"
            data_env.write_text(
                "COMIC_SHELF_SECRET=data_dir_secret\nCOMIC_SHELF_HOST=0.0.0.0\n",
                encoding="utf-8",
            )
            os.environ.pop("COMIC_SHELF_SECRET", None)
            os.environ.pop("COMIC_SHELF_PORT", None)
            os.environ.pop("COMIC_SHELF_HOST", None)

            with patch("app.config.PROJECT_ROOT", Path(tmp_root_dir)):
                with patch.dict(os.environ, {"COMIC_SHELF_DATA": tmp_data_dir}):
                    _load_dotenv()
                    # Tier 2 (root .env) takes precedence over Tier 3 (data dir .env)
                    self.assertEqual(os.environ.get("COMIC_SHELF_SECRET"), "root_secret")
                    self.assertEqual(os.environ.get("COMIC_SHELF_PORT"), "8888")
                    # Tier 3 (data dir .env) provides missing keys as fallback
                    self.assertEqual(os.environ.get("COMIC_SHELF_HOST"), "0.0.0.0")


class TestSecurityConfigValidation(unittest.TestCase):
    def test_distinct_or_empty_tokens_pass_without_warning(self):
        with self.assertNoLogs("app.config", level="WARNING"):
            validate_security_config(auth_secret="", mcp_token="", machine_token="")
            validate_security_config(auth_secret="   ", mcp_token="   ", machine_token=" ")
            validate_security_config(auth_secret="secret-a", mcp_token="", machine_token="")
            validate_security_config(auth_secret="secret-a", mcp_token="mcp-b", machine_token="machine-c")

    def test_colliding_tokens_raise_runtime_error(self):
        collision_cases = [
            ("same-val", "same-val", ""),
            ("same-val", "", "same-val"),
            ("", "same-val", "same-val"),
            ("same-val", "same-val", "same-val"),
            ("  same-val  ", "same-val", "other"),
        ]
        for auth_secret, mcp_token, machine_token in collision_cases:
            with self.subTest(auth_secret=auth_secret, mcp_token=mcp_token, machine_token=machine_token):
                with self.assertRaises(RuntimeError) as ctx:
                    validate_security_config(
                        auth_secret=auth_secret,
                        mcp_token=mcp_token,
                        machine_token=machine_token,
                    )
                # Error message must identify variable names without leaking the secret value
                self.assertNotIn("same-val", str(ctx.exception))

    def test_orphan_sub_tokens_without_auth_secret_log_warning(self):
        cases = [
            ("orphan-mcp-only", "", ["COMIC_SHELF_MCP_TOKEN"], ["orphan-mcp-only"]),
            ("", "orphan-machine-only", ["COMIC_SHELF_MACHINE_TOKEN"], ["orphan-machine-only"]),
            (
                "orphan-mcp-only",
                "orphan-machine-only",
                ["COMIC_SHELF_MCP_TOKEN", "COMIC_SHELF_MACHINE_TOKEN"],
                ["orphan-mcp-only", "orphan-machine-only"],
            ),
        ]
        for mcp_token, machine_token, expected_names, forbidden_secrets in cases:
            with self.subTest(mcp_token=mcp_token, machine_token=machine_token):
                with self.assertLogs("app.config", level="WARNING") as logs:
                    validate_security_config(
                        auth_secret="",
                        mcp_token=mcp_token,
                        machine_token=machine_token,
                    )
                joined = "\n".join(logs.output)
                self.assertIn("COMIC_SHELF_SECRET", joined)
                for name in expected_names:
                    self.assertIn(name, joined)
                for secret_val in forbidden_secrets:
                    self.assertNotIn(secret_val, joined)

    def test_module_globals_used_by_default(self):
        with (
            patch("app.config.AUTH_SECRET", "dup-secret"),
            patch("app.config.MCP_TOKEN", "dup-secret"),
            patch("app.config.MACHINE_TOKEN", ""),
            self.assertRaises(RuntimeError),
        ):
            validate_security_config()

    def test_app_lifespan_invokes_security_validation(self):
        import asyncio

        from app.main import app, lifespan

        async def _enter():
            async with lifespan(app):
                pass

        with (
            patch("app.config.AUTH_SECRET", "dup-secret"),
            patch("app.config.MCP_TOKEN", "dup-secret"),
            patch("app.config.MACHINE_TOKEN", ""),
            self.assertRaises(RuntimeError),
        ):
            asyncio.run(_enter())


if __name__ == "__main__":
    unittest.main()
