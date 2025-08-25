// Initialize localStorage if not already set
if (!localStorage.getItem('fashionWalkHistory')) {
    localStorage.setItem('fashionWalkHistory', JSON.stringify([]));
}
if (!localStorage.getItem('fashionWalkVideoHistory')) {
    localStorage.setItem('fashionWalkVideoHistory', JSON.stringify([]));
}

// Handle dark mode toggle
const themeToggle = document.getElementById('themeToggle');

// Check for saved theme preference or respect OS settings
const prefersDarkMode = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
const savedTheme = localStorage.getItem('theme');

if (savedTheme === 'dark' || (!savedTheme && prefersDarkMode)) {
    document.documentElement.setAttribute('data-theme', 'dark');
    themeToggle.checked = true;
}

themeToggle.addEventListener('change', function() {
    if (this.checked) {
        document.documentElement.setAttribute('data-theme', 'dark');
        localStorage.setItem('theme', 'dark');
    } else {
        document.documentElement.setAttribute('data-theme', 'light');
        localStorage.setItem('theme', 'light');
    }
});

// Handle theme preset selection
document.querySelectorAll('.theme-preset').forEach(preset => {
    preset.addEventListener('click', function() {
        const themeValue = this.getAttribute('data-theme');
        document.getElementById('themeInput').value = themeValue;
        
        // Remove active class from all presets
        document.querySelectorAll('.theme-preset').forEach(p => p.classList.remove('active'));
        
        // Add active class to clicked preset
        this.classList.add('active');
    });
});

// Event listener to trigger file input click when the upload area is clicked
document.getElementById('uploadArea').addEventListener('click', function() {
    document.getElementById('imageInput').click();
});

// Support for drag and drop functionality
const uploadArea = document.getElementById('uploadArea');

['dragenter', 'dragover', 'dragleave', 'drop'].forEach(eventName => {
    uploadArea.addEventListener(eventName, preventDefaults, false);
});

function preventDefaults(e) {
    e.preventDefault();
    e.stopPropagation();
}

['dragenter', 'dragover'].forEach(eventName => {
    uploadArea.addEventListener(eventName, highlight, false);
});

['dragleave', 'drop'].forEach(eventName => {
    uploadArea.addEventListener(eventName, unhighlight, false);
});

function highlight() {
    uploadArea.classList.add('highlight');
}

function unhighlight() {
    uploadArea.classList.remove('highlight');
}

uploadArea.addEventListener('drop', handleDrop, false);

function handleDrop(e) {
    const dt = e.dataTransfer;
    const files = dt.files;
    const fileInput = document.getElementById('imageInput');
    
    if (files.length) {
        fileInput.files = files;
        handleFileSelect(files[0]);
    }
}

// Event listener for when the user selects a file
document.getElementById('imageInput').addEventListener('change', function() {
    const file = this.files[0];
    if (file) {
        handleFileSelect(file);
    } else {
        showStatusMessage('Please select an image to upload.', 'error');
    }
});

function handleFileSelect(file) {
    if (file.type.match('image.*')) {
        const reader = new FileReader();
        
        reader.onloadend = function() {
            // Set the uploaded image source
            const imageURL = reader.result;
            const uploadedImage = document.getElementById('uploadedImage');
            uploadedImage.src = imageURL;
            
            // Also set the comparison original image
            document.getElementById('comparisonOriginal').src = imageURL;

            // Show the image preview container
            document.getElementById('imagePreviewContainer').style.display = 'block';
            
            // Enable the generate button
            document.getElementById('uploadButton').disabled = false;
        };

        reader.readAsDataURL(file);
    } else {
        showStatusMessage('Please select a valid image file.', 'error');
    }
}

// Show status message with optional type (success, error, info)
function showStatusMessage(message, type = 'info') {
    const statusElement = document.getElementById('statusMessage');
    statusElement.innerText = message;
    statusElement.className = 'status-message';
    statusElement.classList.add(type);
    
    // Add pulse animation
    statusElement.classList.add('pulse');
    
    // Remove pulse after 2 seconds
    setTimeout(() => {
        statusElement.classList.remove('pulse');
    }, 2000);
}

// Event listener for the generate background button
document.getElementById('uploadButton').addEventListener('click', function() {
    const fileInput = document.getElementById('imageInput');
    const file = fileInput.files[0];
    const themeInput = document.getElementById('themeInput');
    const selectedTheme = themeInput.value.trim();
    const generateVideo = document.getElementById('generateVideoCheckbox').checked;

    if (file) {
        processImage(file, selectedTheme, generateVideo);
    } else {
        showStatusMessage('Please select an image to upload.', 'error');
    }
});

// Process the image with selected theme
function processImage(file, theme, generateVideo) {
    const reader = new FileReader();
    
    reader.onloadend = function() {
        const base64Image = reader.result.replace(/^data:image\/[a-z]+;base64,/, '');

        // Show loading indicators
        document.getElementById('loadingIndicator').style.display = 'block';
        document.getElementById('statusMessage').innerText = generateVideo ? 
            'Processing image and generating video (this may take a minute)...' : 
            'Processing your image...';
        document.getElementById('loadingSpinner').style.display = 'block';
        document.getElementById('uploadButton').disabled = true;

        // Hide previous video container if it was displayed
        document.getElementById('videoContainer').style.display = 'none';
        
        // Only show the video loading spinner if video generation is requested
        if (generateVideo) {
            document.getElementById('videoLoadingSpinner').style.display = 'block';
        }        const requestBody = { 
            image_base64: base64Image,
            generate_video: generateVideo,
            num_images: 3             // NEW – ask for three images
        };
        if (theme) requestBody.theme = theme;

        fetch('/generate-background', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(requestBody),
        })
        .then(response => {
            if (!response.ok) {
                throw new Error(`Server responded with status ${response.status}`);
            }
            return response.json();
        })
        .then(data => {
            // Enhanced debug logging
            console.log("API Response received:", {
                hasProcessedImage: !!data.processedImageBase64,
                hasGeneratedImages: !!(data.generatedImages && data.generatedImages.length > 0),
                imageCount: data.generatedImages ? data.generatedImages.length : 0,
                hasVideo: !!data.videoUrl
            });
            
            // Hide loading indicators
            document.getElementById('loadingIndicator').style.display = 'none';
            document.getElementById('loadingSpinner').style.display = 'none';
            document.getElementById('uploadButton').disabled = false;
            document.getElementById('videoLoadingSpinner').style.display = 'none';

            // First check if we have any data at all
            const hasData = (data.generatedImages && data.generatedImages.length > 0) || !!data.processedImageBase64;

            if (!hasData) {
                showStatusMessage('No images were generated. Please try again.', 'error');
                return;
            }

            // Check for any returned images via either method
            if (data.generatedImages && data.generatedImages.length > 0) {
                console.log(`Displaying ${data.generatedImages.length} images via gallery mode`);
                displayMultipleImages(data.generatedImages, theme);
            } else if (data.processedImageBase64) {
                console.log("Displaying single image (legacy mode)");
                displayProcessedImage(data.processedImageBase64, theme);
            } else {
                console.error("No images received in the response - falling back to error message");
                showStatusMessage('Error: No images were returned. Please try again.', 'error');
                return; // Exit early since we don't have images to display
            }
            
            // Handle video if it was requested and generated
            if (generateVideo && data.videoUrl) {
                console.log("Video URL received, attempting to display video");
                showVideoInUI(data.videoUrl, data.videoPrompt, data.videoConcepts, theme);
            } else if (generateVideo) {
                console.log("Video was requested but none was returned");
                showStatusMessage('Background generated, but video generation failed.', 'warning');
            }
        })
        .catch(error => {
            console.error('Error:', error);
            document.getElementById('loadingIndicator').style.display = 'none';
            document.getElementById('loadingSpinner').style.display = 'none';
            document.getElementById('uploadButton').disabled = false;
            document.getElementById('videoLoadingSpinner').style.display = 'none';
            showStatusMessage('An error occurred while processing the image.', 'error');
        });
    };

    reader.readAsDataURL(file);
}

// Display processed image and update UI
function displayProcessedImage(base64Image, theme) {
    const processedImage = document.getElementById('processedImage');
    const imageData = 'data:image/jpeg;base64,' + base64Image;
    
    // Update the processed image
    processedImage.src = imageData;
    processedImage.style.display = 'block';
    
    // Update comparison view
    document.getElementById('comparisonGenerated').src = imageData;
    document.getElementById('comparisonView').style.display = 'block';
    
    // Show download button
    const downloadBtn = document.getElementById('downloadBtn');
    downloadBtn.style.display = 'block';
    
    // Success message
    showStatusMessage('Background generated successfully!', 'success');
}

// Display multiple generated images in the UI
function displayMultipleImages(base64Images, theme) {
    console.log("displayMultipleImages called with", base64Images.length, "images");
    
    // Clear existing gallery
    let imageGallery = document.getElementById('imageGallery');
    
    if (!imageGallery) {
        // Create gallery container if it doesn't exist
        console.log("Creating new image gallery element");
        const galleryContainer = document.createElement('div');
        galleryContainer.id = 'imageGallery';
        galleryContainer.className = 'image-gallery';
        document.querySelector('.image-display-container').appendChild(galleryContainer);
        imageGallery = galleryContainer;
    } else {
        console.log("Clearing existing image gallery");
        imageGallery.innerHTML = '';
    }
    
    // Show gallery container and ensure it's visible
    const galleryContainer = document.getElementById('generatedImagesContainer');
    galleryContainer.style.display = 'block';
    
    // Hide single image if displayed
    document.getElementById('processedImage').style.display = 'none';
    
    console.log("Processing", base64Images.length, "images for gallery");
    
    // Process and display each image
    base64Images.forEach((base64Image, index) => {
        // Create image container
        const imageContainer = document.createElement('div');
        imageContainer.className = 'image-container';
        
        // Create image element
        const img = document.createElement('img');
        const imageData = 'data:image/jpeg;base64,' + base64Image;
        img.src = imageData;
        img.className = 'generated-image';
        img.alt = `Generated background ${index + 1}`;
        
        // Create download button
        const downloadBtn = document.createElement('button');
        downloadBtn.className = 'btn btn-primary download-btn';
        downloadBtn.style.display = 'block'; // Ensure button is visible
        downloadBtn.innerHTML = '<i class="fas fa-download"></i> Download';
        downloadBtn.onclick = function() {
            downloadImage(imageData, `fashion-background-${index + 1}.png`);
        };
        
        // Append elements
        imageContainer.appendChild(img);
        imageContainer.appendChild(downloadBtn);
        imageGallery.appendChild(imageContainer);
        
        console.log("Added image", index + 1, "to gallery");
        
        // If it's the first image, use it for comparison
        if (index === 0) {
            document.getElementById('comparisonGenerated').src = imageData;
            document.getElementById('comparisonView').style.display = 'block';
        }
    });
    
    // Hide the default download button since each image has its own
    const mainDownloadBtn = document.getElementById('downloadBtn');
    mainDownloadBtn.style.display = 'none';
    
    // Success message
    showStatusMessage(`${base64Images.length} backgrounds generated successfully!`, 'success');
}

// Display generated video in the UI
function showVideoInUI(videoUrl, videoPrompt, videoConcepts, theme) {
    console.log("showVideoInUI called with URL:", videoUrl);
    
    // Hide video loading spinner
    document.getElementById('videoLoadingSpinner').style.display = 'none';
    
    // Set video source with error handling
    const videoElement = document.getElementById('generatedVideo');
    
    // Add event listeners for video loading
    videoElement.onerror = function(e) {
        console.error('Video failed to load:', videoUrl, e);
        document.getElementById('videoContainer').style.display = 'none';
        document.getElementById('downloadVideoBtn').style.display = 'none';
        showStatusMessage('Generated video could not be displayed.', 'error');
    };
    
    videoElement.onloadeddata = function() {
        console.log('Video loaded successfully');
        // Show video container and download button only after video loads
        document.getElementById('videoContainer').style.display = 'block';
        document.getElementById('downloadVideoBtn').style.display = 'block';
        showStatusMessage('Video generated successfully!', 'success');
    };
      // Make sure the URL is properly formatted for browser use
    // First check if it's a full file path (Windows-style with C:\ or similar)
    if (/^[A-Za-z]:\\/.test(videoUrl) || videoUrl.startsWith('file:///')) {
        // Extract just the filename from the path
        const parts = videoUrl.split(/[\/\\]/);
        const filename = parts[parts.length - 1];
        const urlObj = new URL(window.location.href);
        
        // Assume the file is in the /temp directory
        videoUrl = `${urlObj.origin}/temp/${filename}`;
        console.log("Converted file path to web URL:", videoUrl);
    }
    // Check if we need to prepend the domain for relative URLs
    else if (videoUrl.startsWith('/')) {
        const urlObj = new URL(window.location.href);
        videoUrl = `${urlObj.origin}${videoUrl}`;
        console.log("Added origin to relative URL:", videoUrl);
    }
    
    console.log("Setting video source to:", videoUrl);
    
    // Set the source after setting up event handlers
    videoElement.src = videoUrl;
    
    // Force the video container to be visible
    document.getElementById('videoContainer').style.display = 'block';
    
    // Display concepts used
    const conceptsElement = document.getElementById('videoConcepts');
    if (Array.isArray(videoConcepts)) {
        conceptsElement.textContent = `Camera concepts: ${videoConcepts.join(', ')}`;
    } else if (typeof videoConcepts === 'string') {
        conceptsElement.textContent = `Camera concepts: ${videoConcepts}`;
    }
}

// Function to download an image
function downloadImage(dataUrl, filename) {
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
}

// Function to download a video
document.getElementById('downloadVideoBtn').addEventListener('click', function() {
    const video = document.getElementById('generatedVideo');
    if (video && video.src) {
        const link = document.createElement('a');
        link.href = video.src;
        link.download = `fashion-video-${Date.now()}.mp4`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    }
});

// Display video loading spinner when video generation is selected
document.getElementById('generateVideoCheckbox').addEventListener('change', function() {
    if (this.checked) {
        // Only change the button text, don't show the container or spinner yet
        document.getElementById('uploadButton').textContent = 'Generate Backgrounds & Video';
    } else {
        // Hide video-related elements if unchecked
        document.getElementById('videoContainer').style.display = 'none';
        document.getElementById('uploadButton').textContent = 'Generate Backgrounds';
    }
});

// Initialize the app
function init() {
    // Disable generate button until image is selected
    document.getElementById('uploadButton').disabled = true;
}

// Call init function when page loads
window.addEventListener('DOMContentLoaded', init);
