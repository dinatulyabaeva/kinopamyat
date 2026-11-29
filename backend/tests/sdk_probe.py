"""Verify a running catalog endpoint with the official MCP Python SDK (mcp==1.29.0).

python backend/tests/sdk_probe.py http://127.0.0.1:8787/api/mcp
"""
import asyncio
import sys

from mcp import ClientSession
from mcp.client.streamable_http import streamablehttp_client


async def probe(url: str) -> None:
    async with streamablehttp_client(url) as (read, write, _):
        async with ClientSession(read, write) as session:
            hello = await session.initialize()
            listed = await session.list_tools()
            assert {tool.name for tool in listed.tools} == {"search_catalog", "get_cards"}
            search = await session.call_tool("search_catalog", {"query": "", "limit": 1})
            assert not search.isError
            hit = search.structuredContent["candidates"][0]["id"]
            details = await session.call_tool("get_cards", {"ids": [hit]})
            assert not details.isError
            assert details.structuredContent["cards"][0]["id"] == hit
            print(f"OK protocol={hello.protocolVersion} tools=2 search→get_cards")


if __name__ == "__main__":
    asyncio.run(probe(sys.argv[1]))
