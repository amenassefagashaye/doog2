import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { v4 } from "https://deno.land/std@0.168.0/uuid/mod.ts";

// Types
interface Player {
  id: string;
  ws: WebSocket;
  name: string;
  inGame: boolean;
  bingoCard: number[][];
  markedNumbers: Set<number>;
  joinedAt: Date;
  lastActive: Date;
  isAdmin: boolean;
}

interface Game {
  id: string;
  type: string;
  players: Player[];
  calledNumbers: number[];
  gameActive: boolean;
  startedAt: Date | null;
  maxPlayers: number;
  winner: Player | null;
  winningPattern: string;
}

interface Message {
  type: string;
  playerId?: string;
  admin?: boolean;
  [key: string]: any;
}

// Game State
const games = new Map<string, Game>();
const players = new Map<string, Player>();
const adminPassword = "asse2123";
let totalWins = 0;
let serverStartTime = Date.now();

// Generate BINGO card (5x5 with numbers 1-75)
function generateBingoCard(): number[][] {
  const columns = [
    Array.from({ length: 15 }, (_, i) => i + 1),
    Array.from({ length: 15 }, (_, i) => i + 16),
    Array.from({ length: 15 }, (_, i) => i + 31),
    Array.from({ length: 15 }, (_, i) => i + 46),
    Array.from({ length: 15 }, (_, i) => i + 61)
  ];
  
  const card: number[][] = [];
  
  for (let col = 0; col < 5; col++) {
    const colNumbers = [...columns[col]];
    // Shuffle and take first 5
    for (let i = colNumbers.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [colNumbers[i], colNumbers[j]] = [colNumbers[j], colNumbers[i]];
    }
    
    for (let row = 0; row < 5; row++) {
      if (!card[row]) card[row] = [];
      card[row][col] = colNumbers[row];
    }
  }
  
  // Free space in middle
  card[2][2] = 0; // 0 represents free space
  
  return card;
}

// Generate 90-ball card (9x3)
function generate90BallCard(): number[][] {
  const card: number[][] = Array(3).fill(null).map(() => Array(9).fill(0));
  const columns = Array.from({ length: 9 }, (_, i) => 
    Array.from({ length: 10 }, (_, j) => i * 10 + j + 1)
  );
  
  for (let col = 0; col < 9; col++) {
    const colNumbers = [...columns[col]];
    // Shuffle and take up to 3
    for (let i = colNumbers.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [colNumbers[i], colNumbers[j]] = [colNumbers[j], colNumbers[i]];
    }
    
    const takeCount = Math.floor(Math.random() * 3) + 1; // 1-3 numbers per column
    const selected = colNumbers.slice(0, takeCount).sort((a, b) => a - b);
    
    // Place numbers in random rows
    const rows = [0, 1, 2].sort(() => Math.random() - 0.5).slice(0, takeCount);
    rows.sort((a, b) => a - b);
    
    rows.forEach((row, idx) => {
      card[row][col] = selected[idx];
    });
  }
  
  return card;
}

// Generate 30-ball card (3x3)
function generate30BallCard(): number[][] {
  const numbers = new Set<number>();
  while (numbers.size < 9) {
    numbers.add(Math.floor(Math.random() * 30) + 1);
  }
  
  const card: number[][] = [];
  const arr = Array.from(numbers);
  
  for (let row = 0; row < 3; row++) {
    card[row] = [];
    for (let col = 0; col < 3; col++) {
      card[row][col] = arr[row * 3 + col];
    }
  }
  
  return card;
}

// Check if player has winning pattern
function checkWinningPattern(player: Player, patterns: string[]): string | null {
  const card = player.bingoCard;
  const marked = player.markedNumbers;
  
  // Always count free space as marked
  marked.add(0);
  
  for (const pattern of patterns) {
    let isWinning = false;
    
    switch (pattern) {
      case 'row':
        for (let row = 0; row < card.length; row++) {
          if (card[row].every(num => marked.has(num))) {
            return `row_${row + 1}`;
          }
        }
        break;
        
      case 'column':
        for (let col = 0; col < card[0].length; col++) {
          if (card.every(row => marked.has(row[col]))) {
            return `column_${col + 1}`;
          }
        }
        break;
        
      case 'diagonal':
        // Top-left to bottom-right
        if (card.every((row, idx) => marked.has(row[idx]))) {
          return 'diagonal_1';
        }
        // Top-right to bottom-left
        if (card.every((row, idx) => marked.has(row[card[0].length - 1 - idx]))) {
          return 'diagonal_2';
        }
        break;
        
      case 'four_corners':
        const corners = [
          card[0][0], card[0][card[0].length - 1],
          card[card.length - 1][0], card[card.length - 1][card[0].length - 1]
        ];
        if (corners.every(num => marked.has(num))) {
          return 'four_corners';
        }
        break;
        
      case 'full_house':
        const allNumbers = card.flat();
        if (allNumbers.every(num => marked.has(num))) {
          return 'full_house';
        }
        break;
    }
  }
  
  return null;
}

// Get system statistics
function getSystemStats() {
  const now = Date.now();
  const uptime = Math.floor((now - serverStartTime) / 1000);
  
  const memory = (Deno.memoryUsage().rss / 1024 / 1024).toFixed(2) + " MB";
  
  return {
    uptime: `${Math.floor(uptime / 3600)}h ${Math.floor((uptime % 3600) / 60)}m ${uptime % 60}s`,
    totalPlayers: players.size,
    activeGames: Array.from(games.values()).filter(g => g.gameActive).length,
    memory,
    gamesPlayed: totalWins
  };
}

// Broadcast to all players in a game
function broadcastToGame(gameId: string, message: Message, excludePlayerId?: string) {
  const game = games.get(gameId);
  if (!game) return;
  
  const messageStr = JSON.stringify(message);
  
  game.players.forEach(player => {
    if (player.id !== excludePlayerId && player.ws.readyState === WebSocket.OPEN) {
      player.ws.send(messageStr);
    }
  });
}

// Handle WebSocket connections
async function handleWebSocket(req: Request): Promise<Response> {
  const { socket, response } = Deno.upgradeWebSocket(req);
  const playerId = v4.generate();
  let currentGameId: string | null = null;
  
  // Admin verification
  const url = new URL(req.url);
  const isAdmin = url.searchParams.get('admin') === 'true' && 
                  url.searchParams.get('password') === adminPassword;
  
  socket.onopen = () => {
    const player: Player = {
      id: playerId,
      ws: socket,
      name: `Player_${playerId.substring(0, 4)}`,
      inGame: false,
      bingoCard: [],
      markedNumbers: new Set(),
      joinedAt: new Date(),
      lastActive: new Date(),
      isAdmin
    };
    
    players.set(playerId, player);
    
    // Send initial player ID
    socket.send(JSON.stringify({
      type: 'player_id',
      playerId,
      name: player.name,
      isAdmin
    }));
    
    console.log(`Player connected: ${playerId} ${isAdmin ? '(Admin)' : ''}`);
  };
  
  socket.onmessage = (event) => {
    try {
      const message: Message = JSON.parse(event.data);
      const player = players.get(playerId);
      
      if (!player) return;
      
      player.lastActive = new Date();
      
      // Update message with admin status
      message.admin = player.isAdmin;
      
      handleMessage(player, message, currentGameId);
    } catch (error) {
      console.error('Error handling message:', error);
      socket.send(JSON.stringify({
        type: 'error',
        message: 'Invalid message format'
      }));
    }
  };
  
  socket.onclose = () => {
    const player = players.get(playerId);
    if (player) {
      // Remove from game if in one
      if (currentGameId) {
        const game = games.get(currentGameId);
        if (game) {
          game.players = game.players.filter(p => p.id !== playerId);
          
          // Notify others
          broadcastToGame(currentGameId, {
            type: 'player_left',
            playerId,
            playerName: player.name,
            players: game.players.map(p => ({
              id: p.id,
              name: p.name,
              inGame: p.inGame
            }))
          });
          
          // If game is empty, remove it
          if (game.players.length === 0) {
            games.delete(currentGameId);
          }
        }
      }
      
      players.delete(playerId);
      console.log(`Player disconnected: ${playerId}`);
    }
  };
  
  socket.onerror = (error) => {
    console.error('WebSocket error:', error);
  };
  
  // Message handler
  async function handleMessage(player: Player, message: Message, gameId: string | null) {
    switch (message.type) {
      case 'init':
        // Send current game state
        const allGames = Array.from(games.values());
        const activeGame = allGames.find(g => g.gameActive);
        
        socket.send(JSON.stringify({
          type: 'game_state',
          state: {
            game: activeGame ? {
              id: activeGame.id,
              type: activeGame.type,
              active: activeGame.gameActive,
              playerCount: activeGame.players.length
            } : null,
            players: Array.from(players.values()).map(p => ({
              id: p.id,
              name: p.name,
              inGame: p.inGame
            })),
            calledNumbers: activeGame?.calledNumbers || [],
            totalWins
          }
        }));
        break;
        
      case 'join':
        if (player.inGame) {
          socket.send(JSON.stringify({
            type: 'error',
            message: 'Already in a game'
          }));
          return;
        }
        
        // Find or create game
        let game = Array.from(games.values()).find(g => 
          g.gameActive && g.players.length < g.maxPlayers
        );
        
        if (!game) {
          game = {
            id: v4.generate(),
            type: '75ball',
            players: [],
            calledNumbers: [],
            gameActive: true,
            startedAt: new Date(),
            maxPlayers: 50,
            winner: null,
            winningPattern: ''
          };
          games.set(game.id, game);
        }
        
        // Generate appropriate card
        switch (game.type) {
          case '90ball':
            player.bingoCard = generate90BallCard();
            break;
          case '30ball':
            player.bingoCard = generate30BallCard();
            break;
          default:
            player.bingoCard = generateBingoCard();
        }
        
        player.inGame = true;
        player.markedNumbers.clear();
        player.name = message.name || player.name;
        
        game.players.push(player);
        currentGameId = game.id;
        
        // Send game start to player
        socket.send(JSON.stringify({
          type: 'game_started',
          gameId: game.id,
          card: player.bingoCard,
          gameType: game.type
        }));
        
        // Notify all players in game
        broadcastToGame(game.id, {
          type: 'player_joined',
          playerId: player.id,
          playerName: player.name,
          players: game.players.map(p => ({
            id: p.id,
            name: p.name,
            inGame: p.inGame
          }))
        });
        
        break;
        
      case 'leave':
        if (!player.inGame || !currentGameId) return;
        
        const leaveGame = games.get(currentGameId);
        if (leaveGame) {
          leaveGame.players = leaveGame.players.filter(p => p.id !== playerId);
          player.inGame = false;
          currentGameId = null;
          
          broadcastToGame(leaveGame.id, {
            type: 'player_left',
            playerId,
            playerName: player.name,
            players: leaveGame.players.map(p => ({
              id: p.id,
              name: p.name,
              inGame: p.inGame
            }))
          });
        }
        break;
        
      case 'mark_number':
        if (!player.inGame) return;
        
        const number = message.number;
        if (number !== undefined) {
          player.markedNumbers.add(number);
        }
        break;
        
      case 'claim_win':
        if (!player.inGame || !currentGameId) return;
        
        const winGame = games.get(currentGameId);
        if (!winGame || !winGame.gameActive) {
          socket.send(JSON.stringify({
            type: 'error',
            message: 'No active game'
          }));
          return;
        }
        
        // Check winning patterns based on game type
        let patterns: string[];
        switch (winGame.type) {
          case '90ball':
            patterns = ['row', 'two_rows', 'full_house'];
            break;
          case '30ball':
            patterns = ['full_house'];
            break;
          default:
            patterns = ['row', 'column', 'diagonal', 'four_corners', 'full_house'];
        }
        
        const winningPattern = checkWinningPattern(player, patterns);
        
        if (winningPattern) {
          winGame.winner = player;
          winGame.winningPattern = winningPattern;
          winGame.gameActive = false;
          totalWins++;
          
          // Announce winner to all
          const winnerMessage = {
            type: 'winner',
            playerId: player.id,
            playerName: player.name,
            pattern: winningPattern,
            markedCount: player.markedNumbers.size
          };
          
          broadcastToGame(currentGameId, winnerMessage);
          
          // Also send to the winner
          socket.send(JSON.stringify(winnerMessage));
        } else {
          socket.send(JSON.stringify({
            type: 'error',
            message: 'No winning pattern found'
          }));
        }
        break;
        
      // Admin commands
      case 'start_game':
        if (!player.isAdmin) {
          socket.send(JSON.stringify({
            type: 'error',
            message: 'Admin access required'
          }));
          return;
        }
        
        const gameType = message.gameType || '75ball';
        const maxPlayers = Math.min(Math.max(message.maxPlayers || 50, 2), 100);
        
        const newGame: Game = {
          id: v4.generate(),
          type: gameType,
          players: [],
          calledNumbers: [],
          gameActive: true,
          startedAt: new Date(),
          maxPlayers,
          winner: null,
          winningPattern: ''
        };
        
        games.set(newGame.id, newGame);
        
        // Notify all connected players
        players.forEach(p => {
          if (p.ws.readyState === WebSocket.OPEN) {
            p.ws.send(JSON.stringify({
              type: 'game_started',
              gameId: newGame.id,
              gameType: newGame.type
            }));
          }
        });
        
        break;
        
      case 'call_number':
        if (!player.isAdmin) return;
        
        if (!currentGameId) {
          // Find an active game
          const activeGame = Array.from(games.values()).find(g => g.gameActive);
          if (activeGame) {
            currentGameId = activeGame.id;
          } else {
            socket.send(JSON.stringify({
              type: 'error',
              message: 'No active game'
            }));
            return;
          }
        }
        
        const callGame = games.get(currentGameId);
        if (!callGame || !callGame.gameActive) return;
        
        let number: number;
        const maxNumber = callGame.type === '90ball' ? 90 : 
                         callGame.type === '30ball' ? 30 : 75;
        
        do {
          number = Math.floor(Math.random() * maxNumber) + 1;
        } while (callGame.calledNumbers.includes(number));
        
        callGame.calledNumbers.push(number);
        
        broadcastToGame(currentGameId, {
          type: 'number_called',
          number,
          totalCalled: callGame.calledNumbers.length
        });
        
        break;
        
      case 'reset_game':
        if (!player.isAdmin) return;
        
        if (currentGameId) {
          const resetGame = games.get(currentGameId);
          if (resetGame) {
            resetGame.players.forEach(p => {
              p.inGame = false;
              p.bingoCard = [];
              p.markedNumbers.clear();
              
              p.ws.send(JSON.stringify({
                type: 'game_ended',
                winner: resetGame.winner?.name
              }));
            });
            
            games.delete(currentGameId);
            currentGameId = null;
          }
        }
        break;
        
      case 'end_game':
        if (!player.isAdmin) return;
        
        games.forEach(game => {
          if (game.gameActive) {
            game.gameActive = false;
            
            broadcastToGame(game.id, {
              type: 'game_ended',
              forced: true
            });
          }
        });
        break;
        
      case 'clear_players':
        if (!player.isAdmin) return;
        
        // Remove all non-admin players
        players.forEach((p, id) => {
          if (!p.isAdmin && p.ws.readyState === WebSocket.OPEN) {
            p.ws.close(1000, 'Server cleared by admin');
          }
        });
        break;
        
      case 'get_stats':
        socket.send(JSON.stringify({
          type: 'system_stats',
          stats: getSystemStats()
        }));
        break;
    }
  }
  
  return response;
}

// Main HTTP server
async function handler(req: Request): Promise<Response> {
  const url = new URL(req.url);
  
  // Serve WebSocket
  if (url.pathname === '/ws') {
    return handleWebSocket(req);
  }
  
  // Serve admin page with password check
  if (url.pathname === '/admin') {
    const password = url.searchParams.get('password');
    if (password === adminPassword) {
      return new Response(`
        <!DOCTYPE html>
        <html>
        <head>
          <title>Admin Panel</title>
          <meta http-equiv="refresh" content="0; url=/?admin=true&password=${adminPassword}">
        </head>
        <body>
          <p>Redirecting to admin panel...</p>
        </body>
        </html>
      `, {
        headers: { 'Content-Type': 'text/html' }
      });
    }
    
    return new Response('Admin access denied', { status: 403 });
  }
  
  // Serve frontend HTML
  if (url.pathname === '/' || url.pathname === '/index.html') {
    const html = await Deno.readTextFile('./index.html');
    return new Response(html, {
      headers: { 'Content-Type': 'text/html' }
    });
  }
  
  // API endpoints
  if (url.pathname === '/api/stats') {
    return Response.json({
      status: 'online',
      players: players.size,
      games: games.size,
      uptime: Date.now() - serverStartTime,
      totalWins
    });
  }
  
  // 404 for other routes
  return new Response('Not Found', { status: 404 });
}

// Start server
console.log(`Server starting on http://localhost:8000`);
console.log(`Admin password: ${adminPassword}`);
console.log(`Admin URL: http://localhost:8000/admin?password=${adminPassword}`);

serve(handler, { port: 8000 });