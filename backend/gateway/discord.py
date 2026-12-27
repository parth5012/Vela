from __future__ import annotations

import asyncio

from agent.graph import graph
from db.database import PostgresDB
from utils import config, env_keys
from utils.logger import StructuredLogger

discord = None


def _get_discord():
    global discord
    if discord is None:
        import discord as _discord

        discord = _discord
    return discord


class DiscordGateway:
    def __init__(self, db: PostgresDB):
        self.logger = StructuredLogger("DiscordGateway")
        self.db = db
        self._client = None

    @property
    def client(self):
        return self._ensure_client()

    @client.setter
    def client(self, value):
        self._client = value

    def _ensure_client(self):
        if self._client is None:
            discord_mod = _get_discord()
            intents = discord_mod.Intents.default()
            intents.message_content = True
            intents.messages = True
            self._client = discord_mod.Client(intents=intents)
            self._register_handlers()
        return self._client

    def _register_handlers(self):
        @self._client.event
        async def on_ready():
            self.logger.info("Discord Bot connected", bot_user=str(self._client.user))

        @self._client.event
        async def on_message(message: discord.Message):
            # Check if bot message or message from self
            if message.author == self._client.user or (hasattr(message.author, "bot") and message.author.bot):
                return

            self.logger.info("Received Discord message", channel_id=message.channel.id, author=str(message.author))
            if message.content.startswith("v."):
                try:
                    # T8: sync SQLAlchemy DB call off the gateway event loop.
                    conv_id = await asyncio.to_thread(
                        self.db.get_or_create_discord_conversation, message.channel.id
                    )
                    
                    # Hardcode "personal assistant" agent — ignore any database-defined agent
                    from langchain_core.messages import HumanMessage

                    inputs = {
                        "messages": [HumanMessage(content=message.content)],
                        "telegram_chat_id": 0,
                        "db_conv_id": conv_id,
                        "relevant_memories": [],
                        "next_node": "",
                        "agent": "personal assistant"
                    }
                    
                    async with message.channel.typing():
                        res = await graph.ainvoke(inputs)
                    
                    assistant_reply = "I couldn't process that request."
                    if res.get("messages"):
                        assistant_reply = res["messages"][-1].content
                    
                    await message.channel.send(assistant_reply)
                    self.logger.info("Sent reply to Discord", channel_id=message.channel.id)
                except Exception as e:
                    self.logger.error("Error handling Discord message", error=str(e))

    async def start(self):
        token = config.get(env_keys.DISCORD_BOT_TOKEN)
        if not token or token == "your_discord_bot_token" or token == "mock_token":
            self.logger.warning("DISCORD_BOT_TOKEN is not set or is mock. Discord gateway will not start.")
            return
        self.logger.info("Starting Discord bot client...")
        await self._ensure_client().start(token)

    async def close(self):
        if self._client is None:
            return
        self.logger.info("Closing Discord bot client...")
        await self._client.close()
