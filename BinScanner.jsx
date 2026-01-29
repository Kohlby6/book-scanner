import React, { useState, useRef, useEffect, useCallback } from 'react';

export default function BinScanner() {
  const [stream, setStream] = useState(null);
  const [apiKeys, setApiKeys] = useState({ claude: '', ebay: '' });
  const [showSetup, setShowSetup] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [results, setResults] = useState([]);
  const [processingCount, setProcessingCount] = useState(0);
  const [totalScans, setTotalScans] = useState(0);
  const [hits, setHits] = useState(0);

  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const scanIntervalRef = useRef(null);
  const audioContextRef = useRef(null);

  // Audio feedback - instant audio cues
  const playSound = useCallback((type) => {
    if (!audioContextRef.current) {
      audioContextRef.current = new (window.AudioContext || window.webkitAudioContext)();
    }
    const ctx = audioContextRef.current;
    const oscillator = ctx.createOscillator();
    const gainNode = ctx.createGain();
    
    oscillator.connect(gainNode);
    gainNode.connect(ctx.destination);
    
    if (type === 'hit') {
      // Triple rising tone for profitable item
      oscillator.frequency.setValueAtTime(880, ctx.currentTime);
      oscillator.frequency.setValueAtTime(1100, ctx.currentTime + 0.1);
      oscillator.frequency.setValueAtTime(1320, ctx.currentTime + 0.2);
      gainNode.gain.setValueAtTime(0.3, ctx.currentTime);
      gainNode.gain.exponentialDecayTo && gainNode.gain.exponentialDecayTo(0.01, ctx.currentTime + 0.3);
      oscillator.start(ctx.currentTime);
      oscillator.stop(ctx.currentTime + 0.3);
    } else if (type === 'maybe') {
      // Double tone for maybe
      oscillator.frequency.setValueAtTime(660, ctx.currentTime);
      oscillator.frequency.setValueAtTime(660, ctx.currentTime + 0.15);
      gainNode.gain.setValueAtTime(0.2, ctx.currentTime);
      oscillator.start(ctx.currentTime);
      oscillator.stop(ctx.currentTime + 0.2);
    } else if (type === 'scan') {
      // Quick click for scan acknowledgment
      oscillator.frequency.setValueAtTime(1000, ctx.currentTime);
      gainNode.gain.setValueAtTime(0.1, ctx.currentTime);
      gainNode.gain.exponentialDecayTo && gainNode.gain.exponentialDecayTo(0.01, ctx.currentTime + 0.05);
      oscillator.start(ctx.currentTime);
      oscillator.stop(ctx.currentTime + 0.05);
    }
  }, []);

  const startCamera = async () => {
    try {
      const mediaStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'environment',
          width: { ideal: 1280 },
          height: { ideal: 720 }
        }
      });
      if (videoRef.current) {
        videoRef.current.srcObject = mediaStream;
      }
      setStream(mediaStream);
    } catch (err) {
      alert('Camera access required. Please allow camera permissions.');
    }
  };

  const stopCamera = () => {
    if (stream) {
      stream.getTracks().forEach(track => track.stop());
      setStream(null);
    }
  };

  const captureFrame = async () => {
    if (!videoRef.current || !canvasRef.current) return null;
    
    const canvas = canvasRef.current;
    const video = videoRef.current;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0);
    
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.8));
    const base64 = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result.split(',')[1]);
      reader.readAsDataURL(blob);
    });
    
    return base64;
  };

  const processImage = async (base64) => {
    setProcessingCount(prev => prev + 1);
    
    try {
      // Step 1: Extract title with Claude (optimized prompt for speed)
      const claudeResponse = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKeys.claude,
          'anthropic-version': '2023-06-01'
        },
        body: JSON.stringify({
          model: 'claude-sonnet-4-20250514',
          max_tokens: 150,
          messages: [{
            role: 'user',
            content: [
              {
                type: 'image',
                source: { type: 'base64', media_type: 'image/jpeg', data: base64 }
              },
              {
                type: 'text',
                text: 'Book title and author from image. JSON only: {"t":"Title","a":"Author"} or {"t":""} if none visible.'
              }
            ]
          }]
        })
      });

      if (!claudeResponse.ok) {
        setProcessingCount(prev => prev - 1);
        return;
      }

      const claudeData = await claudeResponse.json();
      let text = claudeData.content[0].text.trim();
      text = text.replace(/```json\n?/g, '').replace(/```\n?/g, '');
      
      const bookInfo = JSON.parse(text);
      
      if (!bookInfo.t) {
        setProcessingCount(prev => prev - 1);
        return;
      }

      // Step 2: Query eBay sold listings
      const query = bookInfo.a ? `${bookInfo.t} ${bookInfo.a} book` : `${bookInfo.t} book`;
      const ebayUrl = `https://svcs.ebay.com/services/search/FindingService/v1?OPERATION-NAME=findCompletedItems&SERVICE-VERSION=1.0.0&SECURITY-APPNAME=${apiKeys.ebay}&RESPONSE-DATA-FORMAT=JSON&keywords=${encodeURIComponent(query)}&itemFilter(0).name=SoldItemsOnly&itemFilter(0).value=true&paginationInput.entriesPerPage=20`;
      
      const ebayResponse = await fetch(ebayUrl);
      const ebayData = await ebayResponse.json();
      const items = ebayData.findCompletedItemsResponse?.[0]?.searchResult?.[0]?.item || [];
      
      let result = {
        id: Date.now() + Math.random(),
        title: bookInfo.t,
        author: bookInfo.a || '',
        timestamp: new Date().toLocaleTimeString()
      };

      if (items.length > 0) {
        const prices = items
          .map(item => parseFloat(item.sellingStatus?.[0]?.currentPrice?.[0]?.__value__ || 0))
          .filter(price => price > 0)
          .sort((a, b) => a - b);
        
        if (prices.length > 0) {
          const median = prices[Math.floor(prices.length / 2)];
          result.median = median.toFixed(2);
          result.soldCount = prices.length;
          
          // Determine verdict
          if (median >= 15) {
            result.verdict = 'HIT';
            playSound('hit');
            setHits(prev => prev + 1);
          } else if (median >= 8) {
            result.verdict = 'MAYBE';
            playSound('maybe');
          } else {
            result.verdict = 'SKIP';
          }
        } else {
          result.verdict = 'NO DATA';
        }
      } else {
        result.verdict = 'NO DATA';
      }

      setResults(prev => [result, ...prev].slice(0, 50));
      setTotalScans(prev => prev + 1);
      
    } catch (error) {
      console.error('Process error:', error);
    } finally {
      setProcessingCount(prev => prev - 1);
    }
  };

  const startScanning = () => {
    setScanning(true);
    playSound('scan');
    
    // Scan every 2 seconds, allow up to 3 parallel processes
    scanIntervalRef.current = setInterval(async () => {
      if (processingCount < 3) {
        const base64 = await captureFrame();
        if (base64) {
          processImage(base64);
        }
      }
    }, 2000);
  };

  const stopScanning = () => {
    setScanning(false);
    if (scanIntervalRef.current) {
      clearInterval(scanIntervalRef.current);
    }
  };

  const manualScan = async () => {
    playSound('scan');
    const base64 = await captureFrame();
    if (base64) {
      processImage(base64);
    }
  };

  const startSession = () => {
    if (!apiKeys.claude || !apiKeys.ebay) {
      alert('Enter both API keys');
      return;
    }
    localStorage.setItem('binscanner_claude', apiKeys.claude);
    localStorage.setItem('binscanner_ebay', apiKeys.ebay);
    setShowSetup(false);
    startCamera();
  };

  useEffect(() => {
    // Load saved keys
    const savedClaude = localStorage.getItem('binscanner_claude') || '';
    const savedEbay = localStorage.getItem('binscanner_ebay') || '';
    if (savedClaude && savedEbay) {
      setApiKeys({ claude: savedClaude, ebay: savedEbay });
    }
    
    return () => {
      stopCamera();
      stopScanning();
    };
  }, []);

  const getVerdictStyle = (verdict) => {
    switch (verdict) {
      case 'HIT': return 'bg-emerald-500 text-white';
      case 'MAYBE': return 'bg-amber-500 text-black';
      case 'SKIP': return 'bg-red-500/50 text-white/70';
      default: return 'bg-zinc-700 text-white/50';
    }
  };

  // Setup screen
  if (showSetup) {
    return (
      <div className="min-h-screen bg-black text-white flex items-center justify-center p-6">
        <div className="w-full max-w-md">
          <div className="text-center mb-8">
            <div className="text-6xl mb-4">📚</div>
            <h1 className="text-3xl font-bold tracking-tight">BIN SCANNER</h1>
            <p className="text-zinc-500 mt-2">Real-time book arbitrage</p>
          </div>
          
          <div className="space-y-4">
            <div>
              <label className="block text-sm text-zinc-400 mb-2">Claude API Key</label>
              <input
                type="password"
                value={apiKeys.claude}
                onChange={(e) => setApiKeys(prev => ({ ...prev, claude: e.target.value }))}
                placeholder="sk-ant-..."
                className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-4 py-3 text-white placeholder-zinc-600 focus:border-emerald-500 focus:outline-none"
              />
            </div>
            
            <div>
              <label className="block text-sm text-zinc-400 mb-2">eBay App ID</label>
              <input
                type="password"
                value={apiKeys.ebay}
                onChange={(e) => setApiKeys(prev => ({ ...prev, ebay: e.target.value }))}
                placeholder="Your-App-ID"
                className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-4 py-3 text-white placeholder-zinc-600 focus:border-emerald-500 focus:outline-none"
              />
            </div>
            
            <button
              onClick={startSession}
              className="w-full bg-emerald-500 text-black font-bold py-4 rounded-lg mt-6 hover:bg-emerald-400 transition-colors"
            >
              START SCANNING
            </button>
          </div>
          
          <div className="mt-8 text-center text-xs text-zinc-600">
            <p>🟢 HIT = $15+ median | 🟡 MAYBE = $8-15 | 🔴 SKIP = &lt;$8</p>
          </div>
        </div>
      </div>
    );
  }

  // Main scanner interface
  return (
    <div className="fixed inset-0 bg-black">
      {/* Camera feed */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className="absolute inset-0 w-full h-full object-cover"
      />
      <canvas ref={canvasRef} className="hidden" />
      
      {/* Scanning indicator overlay */}
      {scanning && (
        <div className="absolute inset-0 pointer-events-none">
          <div className="absolute top-0 left-0 right-0 h-1 bg-emerald-500 animate-pulse" />
          <div className="absolute bottom-0 left-0 right-0 h-1 bg-emerald-500 animate-pulse" />
        </div>
      )}
      
      {/* Processing indicator */}
      {processingCount > 0 && (
        <div className="absolute top-4 left-1/2 -translate-x-1/2 bg-black/80 px-4 py-2 rounded-full">
          <div className="flex items-center gap-2">
            <div className="w-2 h-2 bg-emerald-500 rounded-full animate-ping" />
            <span className="text-white text-sm font-mono">{processingCount} processing</span>
          </div>
        </div>
      )}
      
      {/* Stats bar */}
      <div className="absolute top-4 right-4 bg-black/80 px-4 py-2 rounded-lg">
        <div className="flex gap-4 text-sm font-mono">
          <span className="text-zinc-400">Scans: <span className="text-white">{totalScans}</span></span>
          <span className="text-emerald-400">Hits: {hits}</span>
        </div>
      </div>
      
      {/* Results feed - scrollable list on left side */}
      <div className="absolute left-4 top-20 bottom-32 w-72 overflow-y-auto">
        <div className="space-y-2">
          {results.map((result) => (
            <div
              key={result.id}
              className={`${getVerdictStyle(result.verdict)} rounded-lg p-3 backdrop-blur-sm transition-all duration-300`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex-1 min-w-0">
                  <p className="font-bold text-sm truncate">{result.title}</p>
                  {result.author && (
                    <p className="text-xs opacity-75 truncate">{result.author}</p>
                  )}
                </div>
                <div className="text-right flex-shrink-0">
                  {result.median ? (
                    <>
                      <p className="font-bold text-lg">${result.median}</p>
                      <p className="text-xs opacity-75">{result.soldCount} sold</p>
                    </>
                  ) : (
                    <p className="text-xs">No data</p>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
      
      {/* Control bar */}
      <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black via-black/90 to-transparent p-6">
        <div className="flex items-center justify-center gap-6">
          {/* Auto scan toggle */}
          <button
            onClick={scanning ? stopScanning : startScanning}
            className={`px-8 py-4 rounded-full font-bold text-lg transition-all ${
              scanning 
                ? 'bg-red-500 text-white' 
                : 'bg-zinc-800 text-white hover:bg-zinc-700'
            }`}
          >
            {scanning ? '⏹ STOP AUTO' : '▶ AUTO SCAN'}
          </button>
          
          {/* Manual scan button */}
          <button
            onClick={manualScan}
            disabled={processingCount >= 3}
            className="w-20 h-20 bg-white rounded-full flex items-center justify-center shadow-lg shadow-white/20 hover:scale-105 transition-transform disabled:opacity-50 disabled:scale-100"
          >
            <div className="w-16 h-16 border-4 border-emerald-500 rounded-full" />
          </button>
          
          {/* Settings */}
          <button
            onClick={() => {
              stopScanning();
              stopCamera();
              setShowSetup(true);
            }}
            className="px-6 py-4 bg-zinc-800 text-white rounded-full hover:bg-zinc-700 transition-colors"
          >
            ⚙️
          </button>
        </div>
        
        <p className="text-center text-zinc-500 text-xs mt-4">
          Tap circle for manual scan • Auto scans every 2s
        </p>
      </div>
    </div>
  );
}
