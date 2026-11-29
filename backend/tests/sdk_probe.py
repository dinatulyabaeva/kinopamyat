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
            names = {tool.name for tool in listed.tools}
            assert names in ({"search_catalog", "get_cards"}, {"search_catalog", "get_cards", "get_watch_offers"})
            search = await session.call_tool("search_catalog", {"query": "", "limit": 1})
            assert not search.isError
            hit = search.structuredContent["candidates"][0]["id"]
            details = await session.call_tool("get_cards", {"ids": [hit]})
            assert not details.isError
            assert details.structuredContent["cards"][0]["id"] == hit
            if "get_watch_offers" in names:
                films = await session.call_tool("search_catalog", {"query": "", "scope": "watch", "limit": 1})
                assert not films.isError
                film_id = films.structuredContent["candidates"][0]["id"]
                viewing = await session.call_tool("get_watch_offers", {"ids": [film_id], "filters": {}})
                assert not viewing.isError
                assert viewing.structuredContent["items"][0]["id"] == film_id
            print(f"OK protocol={hello.protocolVersion} tools={len(names)} search→get_cards")


if __name__ == "__main__":
    asyncio.run(probe(sys.argv[1]))
