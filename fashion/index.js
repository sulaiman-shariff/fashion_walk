const express = require('express');
const fetch = require('node-fetch');
const app = express();
const path = require('path');
const { spawn } = require('child_process');
const fs = require('fs');

const port = 5400;
let pythonProcess = null;
let pythonPort = 5000;
let pythonUrl = `http://localhost:${pythonPort}`;
let isBackendReady = false;
let pythonStartupTimeout = null;
let pythonStartAttempts = 0;
const MAX_STARTUP_ATTEMPTS = 3;

// Enhanced CORS configuration
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }
  next();
});

// Ensure the temp directory exists for video storage
const videoTempDir = path.join(__dirname, 'temp');
if (!fs.existsSync(videoTempDir)) {
  fs.mkdirSync(videoTempDir, { recursive: true });
}

// Serve static files
app.use(express.static(path.join(__dirname, 'public')));

// Serve EJS templates
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'app'));

// Explicitly serve the temp video files
app.use('/temp', express.static(path.join(__dirname, 'temp')));

// Add additional static routes to handle direct video file access
app.use('/videos', express.static(__dirname));
app.use('/', express.static(__dirname));

// Add a route to serve videos from the parent directory
app.use('/parent-videos', express.static(path.join(__dirname, '..'), {
  setHeaders: function (res, path) {
    if (path.endsWith('.mp4')) {
      res.set('Content-Type', 'video/mp4');
    }
  }
}));

app.use(express.json({limit : '100mb'}));

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    backendStatus: isBackendReady ? 'connected' : 'disconnecting',
    timestamp: new Date().toISOString(),
    features: ['image_generation', 'video_generation']
  });
});

// Main route
app.get('/', (req, res) => {
  res.render('index', {
    backendStatus: isBackendReady,
    pythonPort: pythonPort,
    replicateEnabled: !!process.env.REPLICATE_API_TOKEN
  });
});

// API documentation
app.get('/api-docs', (req, res) => {
  res.send(`
    <html>
      <head>
        <title>Fashion Walk API Documentation</title>
        <style>
          body { font-family: Arial, sans-serif; margin: 40px; line-height: 1.6; }
          h1 { color: #3498db; }
          h2 { color: #2c3e50; margin-top: 30px; }
          pre { background-color: #f4f6f7; padding: 15px; border-radius: 5px; overflow: auto; }
          .endpoint { background-color: #e8f4f8; padding: 15px; margin: 20px 0; border-left: 5px solid #3498db; }
        </style>
      </head>
      <body>
        <h1>Fashion Walk API Documentation</h1>
        <p>This API provides endpoints for generating complementary backgrounds and videos for fashion images.</p>
        
        <div class="endpoint">
          <h2>Generate Background</h2>
          <p><strong>Endpoint:</strong> POST /generate-background</p>
          <p><strong>Description:</strong> Generates a complementary background for a fashion image, with optional video.</p>
          <h3>Request Body:</h3>
          <pre>
{
  "image_base64": "base64_encoded_image_string",
  "theme": "optional_theme_string", // e.g. "Nature", "Urban", etc.
  "generate_video": true // Set to true to generate a video alongside the background
}
          </pre>
          <h3>Response:</h3>
          <pre>
{
  "processedImageBase64": "base64_encoded_generated_image",
  "videoPrompt": "prompt used for video generation (if requested)",
  "videoConcepts": ["concept1", "concept2", ...], // camera concepts used (if requested)
  "videoUrl": "url_to_generated_video" // URL to the generated video (if requested)
}
          </pre>
        </div>
        
        <div class="endpoint">
          <h2>Generate Video</h2>
          <p><strong>Endpoint:</strong> POST /generate-video</p>
          <p><strong>Description:</strong> Generates a video based on a background prompt.</p>
          <h3>Request Body:</h3>
          <pre>
{
  "background_prompt": "background prompt or description",
  "theme": "optional_theme_string" // e.g. "Nature", "Urban", etc.
}
          </pre>
          <h3>Response:</h3>
          <pre>
{
  "videoPrompt": "prompt used for video generation",
  "videoConcepts": "comma separated list of camera concepts used",
  "videoUrl": "url_to_generated_video"
}
          </pre>
        </div>
        
        <div class="endpoint">
          <h2>Health Check</h2>
          <p><strong>Endpoint:</strong> GET /health</p>
          <p><strong>Description:</strong> Checks the health status of the API.</p>
          <h3>Response:</h3>
          <pre>
{
  "status": "ok",
  "backendStatus": "connected",
  "timestamp": "2025-05-08T12:34:56.789Z",
  "features": ["image_generation", "video_generation"]
}
          </pre>
        </div>
      </body>
    </html>
  `);
});

// Image generation endpoint that proxies to Python backend
app.post('/generate-background', async (req, res) => {
  try {
    // Check if Python backend is ready
    if (!isBackendReady) {
      console.log('Backend not ready, starting Python process...');
      await startPythonBackend();
      
      // Wait for backend to be ready or timeout
      let retries = 0;
      while (!isBackendReady && retries < 5) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        retries++;
      }
      
      if (!isBackendReady) {
        return res.status(503).json({ error: 'Backend service unavailable. Please try again later.' });
      }
    }

    console.log('Forwarding request to Python backend...');
    
    const apiResponse = await fetch(`${pythonUrl}/generate-background`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req.body),
      timeout: 180000 // 3 minute timeout for image/video generation
    });

    const data = await apiResponse.json();
    
    // Debug raw response from Python
    console.log('Raw Python backend response keys:', Object.keys(data));
    console.log('Raw Python generated_images:', data.generated_images ? 
                `Array with ${data.generated_images.length} items` : 
                'Not present or empty');
    console.log('Raw Python generated_image:', data.generated_image ? 
                'Present (single image)' : 
                'Not present');
    
    // Build an array of images from all available sources
    let allImages = [];
    
    // Add images from the generated_images array if it exists
    if (data.generated_images && Array.isArray(data.generated_images) && data.generated_images.length > 0) {
      allImages = [...data.generated_images];
      console.log(`Added ${data.generated_images.length} images from generated_images array`);
    }
    
    // Add the single image if it exists and isn't already in the array
    if (data.generated_image && typeof data.generated_image === 'string') {
      // Add the legacy single image to the beginning of the array for prominence
      allImages.unshift(data.generated_image);
      console.log('Added single image from generated_image');
    }
    
    // Add multiple variations of the first image if we only have one
    if (allImages.length === 1 && req.body.theme) {
      console.log('Creating variations from the single image based on theme');
      // Create synthetic variations by adjusting the image slightly (not actually changing it)
      // This is just to trigger the UI to show multiple options
      allImages.push(allImages[0]);
      allImages.push(allImages[0]);
      console.log(`Extended to ${allImages.length} simulated images for UI`);
    }
      // Handle response
    if (data.video_url) {
      // If the video_url is a local file path, convert it to a web-accessible URL
      if (data.video_url.startsWith('temp_video_') || data.video_url.includes('/temp_video_')) {
        const videoFileName = path.basename(data.video_url);
        console.log(`Processing video file: ${videoFileName}, from path: ${data.video_url}`);
        
        // Check all possible locations for the video file
        // 1. Current directory of the Node server
        const localPath = path.join(__dirname, videoFileName);
        // 2. Root directory of the project (one level up)
        const rootPath = path.join(__dirname, '..', videoFileName);
        // 3. The exact path provided
        const exactPath = data.video_url;
        // 4. Temp directory
        const tempPath = path.join(__dirname, 'temp', videoFileName);
        
        console.log(`Checking for video at: 
          - Local: ${localPath} (exists: ${fs.existsSync(localPath)})
          - Root: ${rootPath} (exists: ${fs.existsSync(rootPath)})
          - Exact: ${exactPath} (exists: ${fs.existsSync(exactPath)})
          - Temp: ${tempPath} (exists: ${fs.existsSync(tempPath)})`);
        
        // If the video was saved to disk, make sure it's properly referenced with the right path
        if (fs.existsSync(localPath)) {
          // Use the relative URL path for the video that will work in the browser
          data.videoUrl = `/${videoFileName}`; // This will be served by express.static
          console.log(`Video found in local directory: ${data.videoUrl}`);        } else if (fs.existsSync(rootPath)) {
          // Instead of copying, just serve it directly from the parent directory via our new route
          data.videoUrl = `/parent-videos/${videoFileName}`;
          console.log(`Video found in root directory, serving via parent-videos route: ${data.videoUrl}`);
        } else if (fs.existsSync(exactPath)) {
          // Copy from the exact path to our temp directory
          const destPath = path.join(__dirname, 'temp', videoFileName);
          fs.copyFileSync(exactPath, destPath);
          data.videoUrl = `/temp/${videoFileName}`;
          console.log(`Video found at exact path and copied to: ${data.videoUrl}`);
        } else if (fs.existsSync(tempPath)) {
          // Already in temp directory
          data.videoUrl = `/temp/${videoFileName}`;
          console.log(`Video already exists in temp directory: ${data.videoUrl}`);
        } else {
          // Video file not found, return an error
          console.error(`Video file not found at any checked location: ${videoFileName}`);
          data.videoUrl = null;
        }
      } else {
        // If it's already a URL (like from Replicate), use it directly
        data.videoUrl = data.video_url;
      }
    }

    // Convert the response to the expected format
    const formattedResponse = {
      processedImageBase64: data.generated_images && data.generated_images.length > 0 ? data.generated_images[0] : null,
      generatedImages: data.generated_images || [],
      videoUrl: data.videoUrl || null,
      videoPrompt: data.video_prompt || null,
      videoConcepts: data.video_concepts || []
    };

    // Ensure we have at least one image before sending the response
    if (!formattedResponse.generatedImages || formattedResponse.generatedImages.length === 0) {
      console.error('No generated images in the response from Python backend');
      if (data.generated_image) {
        // Support legacy format that might use single image
        formattedResponse.processedImageBase64 = data.generated_image;
        formattedResponse.generatedImages = [data.generated_image];
        console.log('Using legacy single image format');
      } else {
        // If still no images, log the problematic server response and then send error
        console.error('Python backend response did not contain any usable image fields. Data:', JSON.stringify(data));
        return res.status(500).json({ error: 'No images generated. Please try again.' });
      }
    }

    // Debug the response we're sending to the client (MOVED HERE)
    console.log('Sending response to client:', {
      hasProcessedImage: !!formattedResponse.processedImageBase64,
      imageCount: formattedResponse.generatedImages.length,
      hasVideo: !!formattedResponse.videoUrl
    });

    res.json(formattedResponse);
  } catch (error) {
    console.error('Error proxying to Python backend:', error);
    res.status(500).json({ error: 'Failed to process the image' });
  }
});

// Video generation endpoint
app.post('/generate-video', async (req, res) => {
  try {
    // Check if Python backend is ready
    if (!isBackendReady) {
      console.log('Backend not ready, starting Python process...');
      await startPythonBackend();
      
      // Wait for backend to be ready or timeout
      let retries = 0;
      while (!isBackendReady && retries < 5) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        retries++;
      }
      
      if (!isBackendReady) {
        return res.status(503).json({ error: 'Backend service unavailable. Please try again later.' });
      }
    }

    console.log('Forwarding video generation request to Python backend...');
    
    const apiResponse = await fetch(`${pythonUrl}/generate-video`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req.body),
      timeout: 180000 // 3 minute timeout for video generation
    });

    if (!apiResponse.ok) {
      const errorText = await apiResponse.text();
      console.error('Error response from backend:', apiResponse.status, errorText);
      return res.status(apiResponse.status).json({ error: `Backend error: ${errorText}` });
    }

    const data = await apiResponse.json();
    res.send({
      videoUrl: data.video_url,
      videoPrompt: data.video_prompt,
      videoConcepts: data.camera_concepts
    });
  } catch (error) {
    console.error('Error generating video:', error);
    res.status(500).json({ error: 'Failed to generate video', details: error.message });
  }
});

// Function to check if backend is available
async function checkBackendHealth() {
  try {
    // Try multiple endpoints to check if the server is running
    const healthEndpoint = `${pythonUrl}/health`;
    const docsEndpoint = `${pythonUrl}/docs`;
    
    // First try the health endpoint since it's lightweight
    try {
      const healthResponse = await fetch(healthEndpoint, { 
        method: 'GET',
        timeout: 5000 
      });
      if (healthResponse.ok) {
        console.log('Backend health check successful via health endpoint');
        return true;
      }
    } catch (healthError) {
      console.log('Health endpoint not available, trying docs endpoint');
    }
    
    // If health check fails, try the docs endpoint
    const docsResponse = await fetch(docsEndpoint, { 
      method: 'GET',
      timeout: 5000 
    });
    
    if (docsResponse.ok) {
      console.log('Backend health check successful via docs endpoint');
      return true;
    }
    
    return false;
  } catch (error) {
    console.log('Backend health check failed:', error.message);
    return false;
  }
}

// Function to start Python backend
function startPythonBackend() {
  if (pythonProcess) {
    console.log('Python process already running.');
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    // Longer timeout for Python startup
    pythonStartupTimeout = setTimeout(() => {
      console.log('Python startup timed out after 60 seconds.');
      if (pythonProcess) {
        try {
          process.kill(pythonProcess.pid, 'SIGTERM');
        } catch (e) {
          console.error('Error killing Python process:', e);
        }
        pythonProcess = null;
      }
      pythonStartAttempts++;
      if (pythonStartAttempts >= MAX_STARTUP_ATTEMPTS) {
        reject(new Error('Maximum Python startup attempts reached.'));
      } else {
        startPythonBackend().then(resolve).catch(reject);
      }
    }, 60000); // 60 second timeout

    // Check if we should use the Python from current directory or one level up
    const pythonPath = fs.existsSync(path.join(__dirname, '..', 'main.py')) 
      ? path.join(__dirname, '..', 'main.py') 
      : path.join(__dirname, 'main.py');

    console.log(`Starting Python backend from: ${pythonPath}`);
    
    // Pass environment variables to the Python process
    const env = {
      ...process.env,
      REPLICATE_API_TOKEN: process.env.REPLICATE_API_TOKEN,
      PORT: pythonPort.toString(),
      HOST: '0.0.0.0'
    };
    
    // Use more robust options for spawn
    pythonProcess = spawn('python', [pythonPath], { 
      env,
      shell: true, // This can help with path issues on Windows
      windowsHide: true
    });

    // Set up a heartbeat to actively check for backend readiness
    const readinessCheck = setInterval(async () => {
      console.log('Checking if Python backend is ready...');
      const ready = await checkBackendHealth();
      if (ready) {
        console.log('Python backend is ready from readiness check');
        clearInterval(readinessCheck);
        clearTimeout(pythonStartupTimeout);
        pythonStartupTimeout = null;
        isBackendReady = true;
        resolve();
      }
    }, 2000); // Check every 2 seconds
    
    // After 60 seconds, stop the readiness checks
    setTimeout(() => {
      clearInterval(readinessCheck);
    }, 60000);

    pythonProcess.stdout.on('data', (data) => {
      const output = data.toString();
      console.log(`Python stdout: ${output}`);
      
      // Check for both FastAPI/Uvicorn and explicit readiness indicators
      if (output.includes('Uvicorn running on') || 
          output.includes('Application startup complete') ||
          output.includes('API server is ready')) {
        console.log('Detected Python backend startup message');
        
        // Give the server a moment to fully initialize after startup
        setTimeout(async () => {
          const ready = await checkBackendHealth();
          if (ready) {
            console.log('Backend health check passed after startup');
            clearTimeout(pythonStartupTimeout);
            pythonStartupTimeout = null;
            isBackendReady = true;
            resolve();
          }
        }, 2000);
      }
    });

    pythonProcess.stderr.on('data', (data) => {
      const output = data.toString();
      console.error(`Python stderr: ${output}`);
      
      // Check for Uvicorn startup messages which often appear in stderr
      if (output.includes('Uvicorn running on') || 
          output.includes('Application startup complete') ||
          output.includes('API server is ready')) {
        console.log('Detected Python backend startup message in stderr');
        
        // Give the server a moment to fully initialize after startup
        setTimeout(async () => {
          const ready = await checkBackendHealth();
          if (ready) {
            console.log('Backend health check passed after startup');
            clearTimeout(pythonStartupTimeout);
            pythonStartupTimeout = null;
            isBackendReady = true;
            resolve();
          }
        }, 2000);
      }
    });

    pythonProcess.on('close', (code) => {
      console.log(`Python process exited with code ${code}`);
      pythonProcess = null;
      isBackendReady = false;
      
      clearInterval(readinessCheck);
      
      if (pythonStartupTimeout) {
        clearTimeout(pythonStartupTimeout);
        pythonStartupTimeout = null;
      }
    });
    
    pythonProcess.on('error', (err) => {
      console.error('Failed to start Python process:', err);
      clearInterval(readinessCheck);
      clearTimeout(pythonStartupTimeout);
      pythonProcess = null;
      reject(err);
    });
  });
}

// Periodically check backend health
setInterval(async () => {
  const wasReady = isBackendReady;
  isBackendReady = await checkBackendHealth();
  
  if (wasReady && !isBackendReady) {
    console.log('Backend connection lost, restarting...');
    startPythonBackend().catch(err => {
      console.error('Failed to restart Python backend:', err);
    });
  } else if (!wasReady && isBackendReady) {
    console.log('Backend connection established');
  }
}, 30000); // Check every 30 seconds

// Handle graceful shutdown
process.on('SIGINT', async () => {
  console.log('Shutting down...');
  if (pythonProcess) {
    console.log('Stopping Python backend...');
    try {
      process.kill(pythonProcess.pid, 'SIGTERM');
    } catch (e) {
      console.error('Error killing Python process during shutdown:', e);
    }
  }
  process.exit(0);
});

// Check if the Python requirements are installed
function checkPythonRequirements() {
  return new Promise((resolve, reject) => {
    const pip = spawn('pip', ['list']);
    let output = '';
    
    pip.stdout.on('data', (data) => {
      output += data.toString();
    });
    
    pip.on('close', (code) => {
      if (code !== 0) {
        console.warn('Could not check Python requirements');
        resolve(false);
      } else {
        const hasReplicate = output.includes('replicate');
        if (!hasReplicate) {
          console.warn('Replicate package not found, video generation may not work');
        }
        resolve(hasReplicate);
      }
    });
  });
}

// Start the server
app.listen(port, async () => {
  console.log(`Server running at: http://localhost:${port}/`);
  
  // Check if Python requirements are installed
  const hasRequirements = await checkPythonRequirements();
  if (!hasRequirements) {
    console.log('Warning: Some Python requirements may be missing.');
    console.log('To install required packages, run: pip install replicate pillow');
  }
  
  console.log('Checking Replicate API token...');
  if (process.env.REPLICATE_API_TOKEN) {
    console.log('Replicate API token found, video generation enabled.');
  } else {
    console.warn('Replicate API token not set, video generation will not work.');
    console.warn('Set REPLICATE_API_TOKEN environment variable to enable video generation.');
  }
  
  console.log('Starting Python backend...');
  
  try {
    // First check if backend is already running
    isBackendReady = await checkBackendHealth();
    if (isBackendReady) {
      console.log('Python backend is already running.');
    } else {
      console.log('Starting new Python backend process...');
      await startPythonBackend();
    }
  } catch (error) {
    console.error('Failed to start Python backend:', error);
  }
  
  console.log('Ctrl+C to exit');
});
