from __future__ import annotations

import io
import os
from datetime import datetime
from typing import TYPE_CHECKING

from utils import config, env_keys
from utils.auth_gate import resolve_google_token_data
from utils.helpers import to_naive_utc
from utils.logger import StructuredLogger

if TYPE_CHECKING:
    from google.oauth2.credentials import Credentials as GoogleCredentials

# Lazy-loaded on first use to avoid eager google.* import memory/latency;
# kept at module scope so tests can patch utils.google_drive.{Credentials,Request,build,MediaIoBaseUpload}.
Credentials = None
Request = None
build = None
MediaIoBaseUpload = None


def _credentials_cls():
    if Credentials is not None:
        return Credentials
    from google.oauth2.credentials import Credentials as google_credentials

    return google_credentials


def _request_cls():
    if Request is not None:
        return Request
    from google.auth.transport.requests import Request as google_request

    return google_request


def _build_fn():
    if build is not None:
        return build
    from googleapiclient.discovery import build as google_build

    return google_build


def _media_upload_cls():
    if MediaIoBaseUpload is not None:
        return MediaIoBaseUpload
    from googleapiclient.http import MediaIoBaseUpload as media_upload

    return media_upload

logger = StructuredLogger("GoogleDriveHelper")

def get_google_credentials(conversation_id: str, db) -> GoogleCredentials | None:
    """
    Retrieves and validates Google OAuth credentials for a given conversation.
    If global environment variables for Google Refresh Token are set, they will be used as a fallback.
    If credentials are expired, attempts to refresh them.
    """
    logger.info("Retrieving Google OAuth credentials", conversation_id=conversation_id)
    
    # 1. Check for global environment variables fallback first
    global_refresh_token = config.get(env_keys.GOOGLE_REFRESH_TOKEN)
    client_id = config.get(env_keys.GOOGLE_CLIENT_ID)
    client_secret = config.get(env_keys.GOOGLE_CLIENT_SECRET)
    
    if global_refresh_token and client_id and client_secret:
        logger.info("Using global Google refresh token from environment variables")
        try:
            creds = _credentials_cls()(
                token=None,
                refresh_token=global_refresh_token,
                token_uri="https://oauth2.googleapis.com/token",
                client_id=client_id,
                client_secret=client_secret,
                scopes=["https://www.googleapis.com/auth/drive.file"]
            )
            # Force refresh to populate access token
            creds.refresh(_request_cls()())
            return creds
        except Exception as e:
            logger.error("Failed to authenticate with global refresh token", error=str(e))
            # Fall back to database if global fails
            logger.info("Falling back to database-driven credentials")

    # 2. Database lookup: Owner-scoped Google credentials.
    token_data = resolve_google_token_data(db)
    
    if not token_data:
        logger.warning("No Google OAuth credentials found in database", conversation_id=conversation_id)
        return None
        
    if not client_id or not client_secret:
        logger.error("Google Client ID or Client Secret not configured in environment variables")
        return None

    # Parse expiry string to naive UTC datetime
    expiry = to_naive_utc(token_data.get("expiry"))

    try:
        # Construct credentials object
        creds = _credentials_cls()(
            token=token_data.get("access_token"),
            refresh_token=token_data.get("refresh_token"),
            token_uri="https://oauth2.googleapis.com/token",
            client_id=client_id,
            client_secret=client_secret,
            scopes=["https://www.googleapis.com/auth/drive.file"],
            expiry=expiry
        )
        
        # Check and refresh if token is expired
        if creds.expired and creds.refresh_token:
            logger.info("Google access token expired, refreshing...", conversation_id=conversation_id)
            creds.refresh(_request_cls()())
            
            # Save updated credentials back to the Owner-scoped row
            updated_expiry = to_naive_utc(creds.expiry) if creds.expiry else None
            existing_owner = db.get_owner_oauth_tokens("google") or token_data or {}
            updated_token_data = {
                **existing_owner,
                "access_token": creds.token,
                "refresh_token": creds.refresh_token,
                "token_uri": creds.token_uri,
                "client_id": creds.client_id,
                "scopes": existing_owner.get("scopes") or creds.scopes,
                "expiry": updated_expiry.isoformat() if updated_expiry else None,
            }
            updated_token_data.pop("client_secret", None)
            db.store_owner_oauth_tokens("google", updated_token_data)
            logger.info("Successfully refreshed and stored updated Google OAuth tokens")
            
        return creds
    except Exception as e:
        logger.error("Failed to load/refresh Google Credentials from database", error=str(e), conversation_id=conversation_id)
        return None

def upload_to_google_drive(credentials: GoogleCredentials, file_name: str, file_bytes: bytes, mime_type: str, folder_name: str = "Vela_CarbonVoice_Dataset") -> str | None:
    """
    Uploads a file (in-memory bytes) to Google Drive inside the specified folder.
    Uses the global GOOGLE_DRIVE_FOLDER_ID environment variable if configured.
    Otherwise, searches or creates the folder dynamically.
    """
    logger.info("Uploading file to Google Drive", file_name=file_name, mime_type=mime_type)
    try:
        service = _build_fn()("drive", "v3", credentials=credentials)
        
        # 1. Resolve folder_id
        global_folder_id = config.get(env_keys.GOOGLE_DRIVE_FOLDER_ID)
        if global_folder_id:
            folder_id = global_folder_id
            logger.info("Using global Google Drive folder ID from environment variables", folder_id=folder_id)
        else:
            # Search for existing folder with the specified name
            query = f"name = '{folder_name}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false"
            results = service.files().list(q=query, fields="files(id)").execute()
            files = results.get("files", [])
            
            if files:
                folder_id = files[0]["id"]
                logger.info("Found existing Google Drive dataset folder", folder_id=folder_id)
            else:
                # Create folder
                folder_metadata = {
                    "name": folder_name,
                    "mimeType": "application/vnd.google-apps.folder"
                }
                folder = service.files().create(body=folder_metadata, fields="id").execute()
                folder_id = folder.get("id")
                logger.info("Created new Google Drive dataset folder", folder_id=folder_id)
            
        # 2. Upload file
        file_metadata = {
            "name": file_name,
            "parents": [folder_id]
        }
        media = _media_upload_cls()(io.BytesIO(file_bytes), mimetype=mime_type, resumable=True)
        uploaded_file = service.files().create(body=file_metadata, media_body=media, fields="id").execute()
        file_id = uploaded_file.get("id")
        logger.info("Successfully uploaded file to Google Drive", file_id=file_id)
        return file_id
    except Exception as e:
        logger.error("Failed to upload file to Google Drive", error=str(e), file_name=file_name)
        return None
